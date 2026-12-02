import { isDeepStrictEqual } from 'node:util'
import { fail } from './store.js'
import { projectRuleEvidence } from '../ai/agent/tools/ruleEvidencePrivacy.js'

const fields = new Set(['match', 'source', 'target', 'routes'])
const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const sameId = (r, id) => typeof r?.id === 'string' && r.id.toLowerCase() === id.toLowerCase()

// 局部草案只保存补丁，合并时使用本机完整原文。未披露的字段始终从原记录保留。
export function resolveRecoveryProposal(args, current, evidence) {
  const patch = args.rulePatch
  if (!patch) {
    if (
      evidence?.draftMode === 'patch' ||
      evidence?.currentRule?.truncated ||
      evidence?.currentRule?.redacted ||
      evidence?.archiveTruncated
    )
      throw fail('rule_patch_required')
    if (
      evidence?.currentRule &&
      !isDeepStrictEqual(current?.ruleJson ?? null, evidence.currentRule.ruleJson)
    )
      throw fail('plan_changed')
    if (!object(args.ruleJson) || JSON.stringify(args.ruleJson).length > 250000)
      throw fail('invalid_arguments')
    return { rule: args.ruleJson }
  }
  if (!evidence || args.ruleJson != null || !object(patch)) throw fail('invalid_arguments')
  const base = current?.ruleJson
  const listKey =
    base && !Object.hasOwn(base, 'install_rules') && Array.isArray(base.installRules)
      ? 'installRules'
      : 'install_rules'
  const rules = base?.[listKey]
  if (rules !== undefined && !Array.isArray(rules)) throw fail('rule_patch_unverifiable')
  const projection = projectRuleEvidence(patch)
  if (projection.redacted || projection.truncated || !isDeepStrictEqual(projection.value, patch))
    throw fail('rule_patch_unverifiable')
  const id = patch.add?.id ?? patch.id
  if (typeof id !== 'string' || !id.trim() || id !== id.trim()) throw fail('invalid_arguments')
  const matches = (rules || []).filter((r) => sameId(r, id))
  let before = null,
    after,
    next
  if (Object.hasOwn(patch, 'add')) {
    if (Object.keys(patch).length !== 1 || !object(patch.add) || matches.length)
      throw fail('rule_patch_unverifiable')
    after = patch.add
    next = [...(rules || []), after]
  } else {
    const visible = evidence.currentRule?.ruleJson?.[listKey]?.filter((r) => sameId(r, id))
    if (
      !object(patch.set) ||
      Object.keys(patch).length !== 2 ||
      matches.length !== 1 ||
      visible?.length !== 1
    )
      throw fail('rule_patch_unverifiable')
    const keys = Object.keys(patch.set)
    if (
      !keys.length ||
      keys.some((k) => !fields.has(k) || !isDeepStrictEqual(matches[0][k], visible[0][k]))
    )
      throw fail('rule_patch_unverifiable')
    before = {
      id,
      ...Object.fromEntries(
        keys.filter((k) => Object.hasOwn(matches[0], k)).map((k) => [k, matches[0][k]])
      )
    }
    after = { id, ...patch.set }
    next = rules.map((r) => (r === matches[0] ? { ...r, ...patch.set } : r))
  }
  return { rule: { ...(base || {}), [listKey]: next }, rulePatch: patch, before, after, id }
}

export function assertPatchSample(proposal, preview) {
  if (proposal.rulePatch && (!preview?.matched || preview.selected?.ruleId !== proposal.id))
    throw fail('rule_patch_unverifiable')
}
