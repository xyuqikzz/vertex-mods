import { createHash } from 'node:crypto'

export const modState = (m) => ({
  id: m.id,
  active: !!m.is_active,
  preference: Number(m.profile_enabled ?? 1)
})
export const sameState = (a, b) => a.active === b.active && a.preference === b.preference
// Keep identity compatible with existing recovery journals. Toggling must not change it.
export const modIdentity = (m) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        m.id,
        m.game_id,
        m.source,
        m.source_mod_key,
        m.version,
        String(m.profile_name || 'default').trim() || 'default',
        m.deploy_domain,
        m.staging_path,
        m.archive_path,
        m.installed_at
      ])
    )
    .digest('hex')

export function requiresFileRecovery(result) {
  return [result, result?.result, result?.lifecycleResult, result?.lifecycleResult?.result].some(
    (r) => r?.needRecovery || r?.fileRecoveryRequired || r?.status === 'needs_repair'
  )
}

export async function executeProfileSteps({
  steps,
  baseline,
  registryState,
  targetProfile,
  get,
  toggle,
  setPreference,
  select,
  restoreSelection,
  assertActive = () => {},
  record = () => {},
  progress = () => {},
  isProfile = true
}) {
  const journal = { baseline, registry: registryState, steps: [], restored: [] }
  const checkpoint = (extra = {}) =>
    record({
      journal,
      result: {
        steps: [...journal.steps],
        restored: [...journal.restored],
        recoveryAvailable: isProfile,
        ...extra
      }
    })
  const unchanged = (before) => {
    const mod = get(before.id)
    return mod && modIdentity(mod) === before.identity && sameState(before, modState(mod))
  }
  let selecting = false
  checkpoint()
  try {
    for (const step of steps) {
      assertActive()
      journal.steps.push({ id: step.id, enabled: step.enabled, status: 'applying' })
      checkpoint()
      progress(step, journal.steps.length)
      await toggle(step.id, step.enabled)
      const current = get(step.id)
      if (!current || !!current.is_active !== step.enabled) throw new Error('management_failed')
      if (isProfile) setPreference(step.id, step.preference)
      journal.steps.at(-1).status = 'completed'
      checkpoint()
    }
    assertActive()
    // Enabling a dependency can change a row touched by an earlier step.
    for (const step of steps) {
      const actual = get(step.id)
      if (
        !actual ||
        !!actual.is_active !== step.enabled ||
        (isProfile && Number(actual.profile_enabled ?? 1) !== step.preference)
      )
        throw new Error('management_failed')
    }
    if (select && targetProfile && targetProfile !== registryState.selected) {
      selecting = true
      await select()
    }
    return { applied: true, steps: journal.steps, recoveryAvailable: false, profile: targetProfile }
  } catch (error) {
    let fileRecoveryRequired = requiresFileRecovery(error)
    if (error.rollbackFailures?.length) journal.fileFailures = [...error.rollbackFailures]
    if (journal.steps.at(-1)?.status === 'applying') journal.steps.at(-1).status = 'failed'
    const safeCheckpoint = (extra) => {
      try {
        checkpoint(extra)
      } catch {
        fileRecoveryRequired = true
      }
    }
    safeCheckpoint()
    // Undo attempted steps in reverse execution order, then any implicit dependency changes.
    const byId = new Map(baseline.map((m) => [m.id, m]))
    const reverseIds = new Set([...journal.steps].reverse().map((s) => s.id))
    for (const before of [...baseline].reverse()) reverseIds.add(before.id)
    for (const id of reverseIds) {
      const before = byId.get(id)
      try {
        if (!before || unchanged(before)) continue
        const mod = get(id)
        if (!mod || modIdentity(mod) !== before.identity) throw new Error('plan_changed')
        if (!!mod.is_active !== before.active) await toggle(id, before.active, true)
        setPreference(id, before.preference)
        if (!unchanged(before)) throw new Error('management_failed')
        journal.restored.push({ id, status: 'restored' })
      } catch (failure) {
        fileRecoveryRequired ||= requiresFileRecovery(failure)
        if (failure.rollbackFailures?.length)
          journal.fileFailures = [...(journal.fileFailures || []), ...failure.rollbackFailures]
        journal.restored.push({ id, status: 'restore_failed' })
      }
      safeCheckpoint()
    }
    let restored = true
    try {
      if (selecting) restored = await restoreSelection()
      restored = restored && baseline.every(unchanged)
    } catch {
      restored = false
    }
    const outcome = {
      rolledBack: restored && !fileRecoveryRequired,
      recoveryAvailable: !restored && isProfile,
      fileRecoveryRequired
    }
    safeCheckpoint(outcome)
    Object.assign(error, outcome, { needRecovery: !outcome.rolledBack, restored: journal.restored })
    throw error
  }
}
