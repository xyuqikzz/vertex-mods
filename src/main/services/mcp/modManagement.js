import { fail } from './store.js'
import { executeProfileSteps, requiresFileRecovery } from '../deployment/profileTransition.js'
import { prepareManagement } from './managementPreview.js'
import {
  withApprovedDeploymentTargets,
  withDeploymentScopeMutationLocks,
  withDeploymentOperationContext
} from '../../ipc/game/deploymentScopeMutationLock.js'

export function createModManagement(deps) {
  const { db, game, registry, lifecyclePlan, lifecycleExecute, thunderToggle } = deps
  const prepare = (...args) => prepareManagement(deps, ...args)
  const get = (id) => db.get('SELECT * FROM mods WHERE id=?', [id])
  async function execute(op, original, ctx, record) {
    const scopes = op.scopes || (await prepare(op.gameId, op.kind, op.request, original)).scopes
    return withDeploymentScopeMutationLocks(
      scopes,
      async (token) =>
        withDeploymentOperationContext({ scopeLockToken: token }, async () => {
          const fresh = await prepare(op.gameId, op.kind, op.request, original)
          if (fresh.hash !== op.planHash) throw fail('plan_changed')
          ctx.assertActive()
          return withApprovedDeploymentTargets(fresh.approvedTargets, async () => {
            let fileRecoveryRequired = false
            function assertApplied(result) {
              if (result?.success) return
              fileRecoveryRequired ||= requiresFileRecovery(result)
              const reasons = [result, result?.lifecycleResult, result?.lifecycleResult?.result]
              throw Object.assign(fail(reasons.some((r) => r?.code === 'plan_changed') ? 'plan_changed' : 'management_failed'), {
                needRecovery: fileRecoveryRequired,
                rollbackFailures: result?.rollbackFailures || result?.lifecycleResult?.rollbackFailures
              })
            }
            async function run(input, recovering = false) {
              const p = await lifecyclePlan(input)
              if (!p?.success || !p.primaryAction) throw fail('management_failed')
              if (!recovering) ctx.assertActive()
              const r = await lifecycleExecute(
                { action: p.primaryAction },
                recovering ? { ...ctx, signal: undefined } : ctx
              )
              assertApplied(r)
            }
            if (op.kind === 'mod_reorder') {
              try {
                await run(fresh.nativeAction)
              } catch (error) {
                record({ result: { fileRecoveryRequired: fileRecoveryRequired || requiresFileRecovery(error) } })
                throw error
              }
              return { applied: true, affected: fresh.baseline.length }
            }
            const isProfile = op.kind.startsWith('profile_')
            async function toggle(id, enabled, recovering = false) {
              if (!recovering) ctx.assertActive()
              const m = get(id)
              if (!m) throw fail('plan_changed')
              if (!!m.is_active === enabled) return
              if (m.source === 'thunderstore') {
                const r = await thunderToggle(fresh.game, m, enabled, async () => {
                  if (!recovering) ctx.assertActive()
                  if (
                    !recovering &&
                    op.kind === 'mod_set_enabled' &&
                    (await prepare(op.gameId, op.kind, op.request, original)).hash !== op.planHash
                  )
                    throw fail('plan_changed')
                })
                assertApplied(r)
              } else
                await run(
                  { actionType: enabled ? 'enable_mod' : 'disable_mod', installedModId: id },
                  recovering
                )
              if (!!get(id)?.is_active !== enabled) throw fail('management_failed')
            }
            return executeProfileSteps({
              ...fresh, isProfile, get, toggle, record, assertActive: () => ctx.assertActive(),
              setPreference: (id, pref) => db.run('UPDATE mods SET profile_enabled=? WHERE id=?', [pref, id]),
              select: () => registry(fresh.game, { expected: fresh.registryState, selected: fresh.targetProfile }),
              restoreSelection: async () => {
                const actual = await registry(fresh.game)
                if (actual.selected !== fresh.targetProfile) return actual.selected === fresh.registryState.selected
                await registry(fresh.game, { expected: actual, selected: fresh.registryState.selected })
                return true
              }
            })
          })
        }),
      { ownerId: op.id, operation: op.kind, signal: ctx.signal }
    )
  }
  return {
    prepare,
    execute,
    list: async (id, { offset = 0, limit = 20, profileName = '' } = {}) => {
      const g = game(id)
      if (!g) throw fail('reference_not_found')
      const profiles = await registry(g)
      const rows = db.all(
        "SELECT id,name,source,COALESCE(NULLIF(profile_name,''),'default') AS profile,is_active AS enabled,priority_order AS priority FROM mods WHERE game_id=? AND endpoint_type=0 AND (?='' OR lower(COALESCE(NULLIF(profile_name,''),'default'))=lower(?)) ORDER BY priority_order,id",
        [id, profileName, profileName]
      )
      return {
        source: g.source,
        ...profiles,
        mods: rows.slice(offset, offset + limit),
        total: rows.length,
        offset,
        hasMore: offset + limit < rows.length
      }
    }
  }
}
