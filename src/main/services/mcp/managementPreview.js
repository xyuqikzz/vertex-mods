import { modState, modIdentity, sameState } from '../deployment/profileTransition.js'
import { normalizeDeploymentPath as physical } from '../../utils/deploymentPathIdentity.js'
import { createHash } from 'node:crypto'
import { inspectDeploymentImpact, previewDeploymentOwners } from '../../ipc/game/deployReconciler.js'
import { digest, fail } from './store.js'
import { redactText } from './projection.js'
import { configApprovalRows, gameFingerprint } from './installGuard.js'
import { isUnifiedDeploySource, resolveModDeployDomain } from '../../db/mods/modDeployment.js'
import { planSourceProfileSwitch } from '../../ipc/game/sourceProfileManager.js'

const profile = (m) => String(m?.profile_name || 'default').trim() || 'default'
const key = (v) =>
  String(v || '')
    .trim()
    .toLowerCase()
export { modState, modIdentity, sameState }

// 对比生效账本和目标状态的真实部署计划，预演本身不写玩家目录。
async function fileImpact(gameId, rows, after, readOwners, full, cache) {
  const changes = { add: 0, remove: 0, overwrite: 0, adopt: 0, paths: [], missingManifest: [] }
  const hash = createHash('sha256'),
    covered = new Set(),
    domains = new Map()
  const affectedPaths = new Map()
  const recordsById = new Map(rows.map((m) => [m.id, m]))
  for (const m of rows.filter((m) => after.has(m.id) && isUnifiedDeploySource(m.source))) {
    const domain = m.deploy_domain || resolveModDeployDomain(m)
    if (domain)
      domains.set(domain, { gameId, source: m.source, endpointType: 0, deployDomain: domain })
  }
  for (const scope of domains.values()) {
    const { owners, plan, manifestRows, preservedTargets } = await readOwners(scope, after, { full, previewManifestCache: cache.manifests })
    const old = new Map(
      owners.filter((o) => o.target_path).map((o) => [physical(o.target_path), o])
    )
    const next = new Map(plan.map((f) => [physical(f.targetPath), f]))
    for (const f of manifestRows) covered.add(f.modId)
    for (const o of owners) covered.add(o.owner_mod_id)
    for (const dest of [...new Set([...old.keys(), ...next.keys()])].sort()) {
      const prev = old.get(dest),
        projected = next.get(dest)
      const before = prev?.owner_mod_id || 0,
        resulting = projected?.winnerModId || 0
      hash.update(
        JSON.stringify([
          scope.deployDomain,
          dest,
          before,
          prev?.file_hash,
          resulting,
          projected?.fileHash,
          projected?.sourcePath
        ]) + '\n'
      )
      const cacheKey = JSON.stringify([scope.deployDomain, dest, resulting, projected?.sourcePath,
        projected?.fileHash, !!preservedTargets?.has(dest)])
      if (!cache.targets.has(cacheKey)) cache.targets.set(cacheKey, await inspectDeploymentImpact(projected, prev, {
        scope, preservedTargets, incremental: !full, ownerRecord: prev && recordsById.get(prev.owner_mod_id)
      }))
      const impact = cache.targets.get(cacheKey)
      hash.update(JSON.stringify(impact))
      const type = impact.type
      if (!type) continue
      affectedPaths.set(dest, {
        path: redactText(projected?.targetRelativePath || prev.target_relative_path),
        before,
        after: resulting,
        type,
        unmanaged: !before && !!impact.stamp
      })
    }
  }
  changes.missingManifest = [...after.keys()].filter((id) => !covered.has(id))
  return { changes, affectedPaths, hash: hash.digest('hex') }
}

export async function prepareManagement(deps, gameId, action, args, original) {
  const { db, game, registry, dependencies } = deps,
    g = game(gameId)
  if (!g) throw fail('reference_not_found')
  const isProfile = action.startsWith('profile_')
  const registryState = isProfile ? await registry(g) : null
  const rows = db.all(
    'SELECT * FROM mods WHERE game_id=? AND endpoint_type=0 ORDER BY priority_order,id',
    [gameId]
  )
  const byId = new Map(rows.map((m) => [m.id, m])),
    after = new Map(),
    steps = []
  let targetProfile = '',
    nativeAction = null
  function addStep(m, enabled, preference, visited = new Set()) {
    if (!m || !byId.has(m.id)) throw fail('permission_denied')
    if (visited.has(m.id)) return
    visited.add(m.id)
    if (enabled && !m.is_active && m.source !== 'thunderstore') {
      for (const dep of dependencies(m))
        if (!dep.is_active)
          addStep(dep, true, isProfile ? Number(dep.profile_enabled ?? 1) : 1, visited)
    }
    const planned = steps.find((step) => step.id === m.id)
    if (planned && planned.enabled !== enabled) throw fail('plan_changed')
    after.set(m.id, { active: enabled, preference })
    if (planned) planned.preference = preference
    else steps.push({ id: m.id, enabled, preference })
  }
  if (action === 'mod_set_enabled') {
    const m = byId.get(args.installedModId)
    if (!m) throw fail('reference_not_found')
    addStep(m, args.enabled, Number(args.enabled))
  } else if (action === 'mod_reorder') {
    const mods = args.ids.map((id) => byId.get(id)),
      first = mods[0]
    if (
      !first ||
      mods.some((m) => !m || m.source !== first.source || key(profile(m)) !== key(profile(first)))
    )
      throw fail('invalid_arguments')
    if (!isUnifiedDeploySource(first.source)) throw fail('reorder_unsupported')
    const group = rows.filter(
      (m) => m.source === first.source && key(profile(m)) === key(profile(first))
    )
    if (new Set(args.ids).size !== group.length || args.ids.length !== group.length)
      throw fail('order_incomplete')
    mods.forEach((m, i) => after.set(m.id, { active: !!m.is_active, priority: i }))
    nativeAction = { actionType: 'reorder_priority', ids: args.ids }
  } else if (action === 'profile_switch') {
    targetProfile = registryState.list.find((p) => key(p) === key(args.profileName))
    if (!targetProfile) throw fail('profile_unavailable')
    if (g.source !== 'thunderstore') {
      const scoped = rows.filter((m) => key(m.source) === key(g.source))
      const plan = planSourceProfileSwitch(
        scoped.filter((m) => m.is_active),
        scoped.filter((m) => key(profile(m)) === key(targetProfile))
      )
      for (const m of plan.disable) addStep(m, false, Number(m.profile_enabled ?? 1))
      for (const m of plan.enable) addStep(m, true, Number(m.profile_enabled ?? 1))
    }
  } else if (action === 'profile_restore') {
    if (!original?.journal?.baseline || !original.result?.recoveryAvailable)
      throw fail('recovery_unavailable')
    targetProfile = original.journal.registry.selected
    if (!registryState.list.includes(targetProfile)) throw fail('profile_unavailable')
    for (const prev of [...original.journal.baseline].reverse()) {
      const m = byId.get(prev.id)
      if (!m || modIdentity(m) !== prev.identity) throw fail('plan_changed')
      if (!sameState(prev, modState(m))) addStep(m, prev.active, prev.preference)
    }
  } else throw fail('invalid_arguments')
  const full = action === 'mod_reorder'
  const readOwners = deps.previewOwners || previewDeploymentOwners
  const mutations = steps.filter((step) => !!byId.get(step.id).is_active !== step.enabled)
  const projected = full ? after : new Map(mutations.map((step) => [step.id, after.get(step.id)]))
  const cache = { manifests: new Map(), targets: new Map() }
  const file = await fileImpact(gameId, rows, projected, readOwners, full, cache)
  // Profile 和依赖按步骤切换。计数按唯一物理路径，最终状态相同的中间写入也纳入审批。
  const groups = new Map()
  for (const step of mutations) {
    const row = byId.get(step.id), domain = row.deploy_domain || resolveModDeployDomain(row)
    if (!isUnifiedDeploySource(row.source)) continue
    if (!groups.has(domain)) groups.set(domain, [])
    groups.get(domain).push(step)
  }
  for (const group of groups.values()) {
    const prefix = new Map()
    for (const step of group.slice(0, -1)) {
      prefix.set(step.id, after.get(step.id))
      const interim = await fileImpact(gameId, rows, prefix, readOwners, false, cache)
      file.hash = digest([file.hash, interim.hash])
      for (const [dest, change] of interim.affectedPaths) {
        if (!file.affectedPaths.has(dest)) file.affectedPaths.set(dest, { ...change, intermediate: true })
      }
    }
  }
  for (const change of file.affectedPaths.values()) file.changes[change.type]++
  file.changes.paths = [...file.affectedPaths.values()].slice(0, 100)
  const affected = [...after.keys()].map((id) => byId.get(id))
  if (action === 'mod_set_enabled' && affected[0]?.source === 'thunderstore') {
    const mod = affected[0]
    if (!!mod.is_active === args.enabled) file.changes.missingManifest = []
    else {
      const impact = await deps.previewThunder(g, mod, args.enabled)
      file.changes.paths = impact.paths
        .slice(0, 100)
        .map((change) => ({ ...change, path: redactText(change.path) }))
      for (const change of impact.paths) file.changes[change.type]++
      file.changes.missingManifest = impact.complete ? [] : [mod.id]
      file.hash = digest([file.hash, impact.hash])
    }
  }
  // Thunderstore 配置之间物理隔离；切换只改变下一次启动使用的模组集合。
  const profileMembers =
    targetProfile && g.source === 'thunderstore' && targetProfile !== registryState.selected
      ? rows.filter(
          (m) =>
            m.source === 'thunderstore' &&
            m.is_active &&
            [key(targetProfile), key(registryState.selected)].includes(key(profile(m)))
        )
      : []
  const configChanges = [], configEvidence = []
  for (const step of steps) {
    const record = byId.get(step.id)
    if (!!record.is_active === step.enabled || record.source === 'thunderstore' || !deps.inspectConfig) continue
    const cfg = await deps.inspectConfig(record, step.enabled)
    configChanges.push(...configApprovalRows(cfg.restores, false), ...configApprovalRows(cfg.changes))
    configEvidence.push(...cfg.evidence)
  }
  const preview = {
    gameName: g.name,
    action,
    source: g.source,
    profile: registryState?.selected || profile(affected[0]),
    targetProfile,
    mods: [...affected, ...profileMembers.filter((m) => !after.has(m.id))].map((m) => ({
      id: m.id,
      name: redactText(m.name || m.source_mod_key || String(m.id)).slice(0, 160),
      profile: profile(m),
      before: after.has(m.id) ? !!m.is_active : key(profile(m)) === key(registryState.selected),
      after: after.get(m.id)?.active ?? key(profile(m)) === key(targetProfile),
      previousPriority: m.priority_order,
      priority: after.get(m.id)?.priority
    })),
    configChanges,
    changes: file.changes
  }
  const hash = digest([
    gameFingerprint(g),
    registryState,
    action,
    args,
    rows.map((m) => [
      modIdentity(m),
      m.is_active,
      m.profile_enabled,
      m.priority_order,
      digest(m.metadata_json || ''),
      m.dependencies_json,
      m.files_json,
      m.source_root_path
    ]),
    file.hash,
    configEvidence,
    steps,
    preview
  ])
  return {
    hash,
    preview,
    steps,
    nativeAction,
    registryState,
    targetProfile,
    game: g,
    approvedTargets: [...file.affectedPaths.keys()],
    baseline: affected.map((m) => ({ ...modState(m), identity: modIdentity(m) })),
    scopes: [
      { gameId, endpointType: 0, deployDomain: 'mcp-profile' },
      ...rows.map((m) => ({
        gameId,
        endpointType: 0,
        source: m.source,
        deployDomain: m.deploy_domain || resolveModDeployDomain(m)
      }))
    ]
  }
}
