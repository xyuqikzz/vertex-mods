import { resolveRecoveryProposal, assertPatchSample } from './recoveryRulePatch.js'
import { randomUUID } from 'node:crypto'
import { digest, fail } from './store.js'
import { project, projectOpen } from './projection.js'
import { recoveryPreviewHash, recoveryFilePreview } from './taskRecovery.js'

const diagnose = 'vertex.install.failure_diagnose'
const inspect = 'vertex.install.archive.inspect'
const reference = 'vertex.install_rule.reference_docs'
const preview = 'vertex.install.rule.match_preview'
let service
export function bindLocalRecovery(value) {
  service = value
}
export function openLocalRecovery(jobId) {
  if (!service) throw fail('diagnosis_unavailable')
  return service.open(jobId)
}

export function createLocalRecoveryDrafts({
  store,
  backend,
  accountState,
  accountGeneration,
  changed
}) {
  const name = (account, jobId) => 'recovery:' + digest([account, jobId])
  const clipping = (v) => {
    const text = JSON.stringify(v ?? null, null, 2)
    return { text: text.slice(0, 60000), truncated: text.length > 60000 }
  }
  const saving = new Set()
  function read(jobId) {
    const draft = store.getRecovery(name(accountState(), jobId))
    if (!draft) return []
    const status =
      draft.status === 'executing' && !saving.has(draft.id) ? 'interrupted' : draft.status
    return [{ id: draft.id, local: true, status, preview: draft.preview }]
  }
  async function open(jobId) {
    const account = accountState(),
      generation = accountGeneration()
    const check = () => {
      if (account !== accountState() || generation !== accountGeneration())
        throw fail('interrupted')
    }
    const recovery = await backend.taskRecovery(jobId)
    check()
    const allowed = recovery.evidence.canDraft
      ? [diagnose, inspect, reference, preview]
      : [diagnose]
    return {
      evidence: recovery.evidence,
      allowed,
      async invoke(tool, args, ctx) {
        check()
        if (
          !allowed.includes(tool) ||
          !backend.toolEnabled(tool) ||
          (args?.jobId && args.jobId !== jobId)
        )
          throw fail('permission_denied')
        if (tool === diagnose) return { success: true, evidence: recovery.evidence }
        if (tool === inspect)
          return {
            success: true,
            entries: recovery.evidence.archiveEntries,
            truncated: recovery.evidence.archiveTruncated
          }
        if (tool === reference) {
          const result = await backend.read(
            'rule_reference',
            {
              docId:
                args.document === 'source-install-rule-user-guide'
                  ? args.document
                  : 'install-rule-reference',
              section: String(args.keyword || '').slice(0, 160),
              sectionOffset: Math.min(1000, Math.max(0, Number(args.sectionOffset) || 0)),
              limit: 5
            },
            { gameId: recovery.gameId },
            ctx
          )
          check()
          return project(result, 0, true)
        }
        const base = await backend.ruleCurrent(recovery.gameId)
        const proposal = resolveRecoveryProposal(args, base, recovery.evidence)
        const { rule, rulePatch } = proposal
        const archiveHash = await backend.sampleFingerprint(recovery.target)
        const result = await backend.previewRule(
          recovery.gameId,
          rule,
          recovery.target,
          { offset: 0, maxResults: 30 },
          ctx
        )
        check()
        if (
          !result.validation?.valid ||
          !result.preview?.matched ||
          !result.preview?.mappings?.length
        )
          return {
            success: false,
            validation: projectOpen(result.validation),
            preview: recoveryFilePreview(result.preview),
            errorCode: 'sample_not_matched'
          }
        assertPatchSample(proposal, result.preview)
        const sampleHash = recoveryPreviewHash(result.preview)
        if (ctx.signal?.aborted) throw fail('cancelled')
        const id = 'draft_' + randomUUID()
        const draft = {
          id,
          gameId: recovery.gameId,
          jobId,
          stamp: recovery.stamp,
          account,
          baseHash: digest(base.ruleJson || null),
          archiveHash,
          sampleHash,
          ...(rulePatch ? { rulePatch } : { rule }),
          status: 'awaiting_confirmation',
          preview: {
            partial: !!rulePatch,
            current: rulePatch ? (proposal.before ? clipping(proposal.before) : null) : base.ruleJson ? clipping(base.ruleJson) : null,
            proposed: clipping(rulePatch ? proposal.after : rule),
            sample: recoveryFilePreview(result.preview)
          }
        }
        const k = name(account, jobId)
        if (saving.has(store.getRecovery(k)?.id)) throw fail('plan_changed')
        store.putRecovery(k, draft)
        changed()
        return {
          success: true,
          matched: true,
          draftReady: true,
          saved: false,
          mappings: draft.preview.sample.mappings,
          summary: result.preview.summary
        }
      }
    }
  }
  async function save(jobId, id) {
    const account = accountState(),
      generation = accountGeneration(),
      k = name(account, jobId)
    const draft = store.getRecovery(k)
    if (!draft || draft.id !== id) throw fail('reference_not_found')
    if (draft.status === 'succeeded') return
    if (draft.status !== 'awaiting_confirmation' || saving.has(id))
      throw fail('confirmation_expired')
    saving.add(id)
    store.putRecovery(k, { ...draft, status: 'executing' })
    changed()
    try {
      const r = await backend.taskRecovery(jobId)
      if (
        r.stamp !== draft.stamp ||
        !r.evidence.canDraft ||
        (await backend.sampleFingerprint(r.target)) !== draft.archiveHash
      )
        throw fail('plan_changed')
      const ctx = {
        mode: 'safe',
        userConfirmed: true,
        assertActive: () => {
          if (account !== accountState() || generation !== accountGeneration())
            throw fail('interrupted')
          if (!backend.toolEnabled('vertex.install_rule.save_config'))
            throw fail('permission_denied')
        }
      }
      const current = await backend.ruleCurrent(r.gameId)
      if (digest(current.ruleJson || null) !== draft.baseHash) throw fail('plan_changed')
      const proposal = resolveRecoveryProposal({ ruleJson: draft.rule, rulePatch: draft.rulePatch }, current, r.evidence)
      const checked = await backend.previewRule(
        r.gameId,
        proposal.rule,
        r.target,
        { offset: 0, maxResults: 30 },
        ctx
      )
      if (!checked.validation?.valid || recoveryPreviewHash(checked.preview) !== draft.sampleHash)
        throw fail('plan_changed')
      assertPatchSample(proposal, checked.preview)
      if (
        digest((await backend.ruleCurrent(r.gameId)).ruleJson || null) !== draft.baseHash ||
        account !== accountState() ||
        generation !== accountGeneration()
      )
        throw fail('plan_changed')
      if (!backend.toolEnabled('vertex.install_rule.save_config')) throw fail('permission_denied')
      await backend.saveRule(r.gameId, proposal.rule, '', ctx, draft.baseHash, !!draft.rulePatch)
      store.putRecovery(k, { ...draft, status: 'succeeded' })
    } catch (error) {
      store.putRecovery(k, { ...draft, status: 'failed_operation' })
      throw error
    } finally {
      saving.delete(id)
      changed()
    }
  }
  return { open, read, save }
}
