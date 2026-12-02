import { requiresIndependentDeployment } from '../../ipc/game/deploymentFilePolicy.js'
import { normalizeDeploymentPath } from '../../utils/deploymentPathIdentity.js'
import { isRealPathInside } from '../../ipc/game/install-engine/pathSafety.js'
import { inspectSourceModpackActualItem } from '../../db/mods/sourceModpackInstances.js'
import fs from 'node:fs'
import path from 'node:path'
import dbInstance from '../../db/dbInstance.js'
import { parseJsonArray, parseJsonObject } from '../../../shared/utils/json-values.js'
import { resolveInstallRulePlanFromMetadata } from '../../ipc/game/installRulePlatform.js'
import { isPathInsideOrEqual } from '../../utils/path-boundary.js'

function hasKind(root, file, kind, expectedSize) {
  if (
    !root ||
    !file ||
    typeof file !== 'string' ||
    !path.isAbsolute(file) ||
    !isPathInsideOrEqual(root, file) ||
    !isRealPathInside(root, file)
  )
    return false
  try {
    const stat = fs.statSync(file)
    return kind === 'dir'
      ? stat.isDirectory()
      : stat.isFile() && (expectedSize == null || stat.size === expectedSize)
  } catch {
    return false
  }
}

export function hasThunderstoreFileEvidence(files, active, targetRoot, disabledRoot) {
  return (
    Array.isArray(files) &&
    files.length > 0 &&
    files.every((file) => {
      if (typeof file !== 'string' || !targetRoot || !isPathInsideOrEqual(targetRoot, file))
        return false
      if (active) return hasKind(targetRoot, file, 'file')
      return (
        !!disabledRoot &&
        hasKind(disabledRoot, path.resolve(disabledRoot, path.relative(targetRoot, file)), 'file')
      )
    })
  )
}

// Check every declared artifact. Files shadowed by a higher-priority mod still need their staging source.
export function hasInstalledFileEvidence(mod, verifyContent = false) {
  if (
    !mod?.id ||
    ['repair_required', 'lock_failed', 'unlock_failed'].includes(mod.source_lock_state)
  )
    return false
  if (verifyContent && !inspectSourceModpackActualItem(mod.id).contentIntact) return false
  const meta = parseJsonObject(mod.metadata_json)
  const active = Number(mod.is_active) === 1
  const targetRoot = meta.targetPath || mod.target_path || meta.installRoot
  const sourceRoot = meta.stagingPath || mod.staging_path
  if (mod.source === 'thunderstore') {
    return hasThunderstoreFileEvidence(
      parseJsonArray(mod.files_json),
      active,
      targetRoot,
      meta.disabledRoot
    )
  }
  const plan = resolveInstallRulePlanFromMetadata(meta, null)
  const manifest = dbInstance.all(
    'SELECT source_path, target_path, file_size, deploy_method, metadata_json FROM mod_file_manifest WHERE mod_id=?',
    [mod.id]
  )
  let entries = manifest.map((m) => ({
    sourcePath: m.source_path,
    targetPath: m.target_path,
    kind: parseJsonObject(m.metadata_json).targetType
  }))
  if (plan) {
    if (!Array.isArray(plan.operations)) return false
    entries = plan.operations
  }
  if (!entries.length) return false
  const key = normalizeDeploymentPath
  const manifestByPath = new Map(manifest.map((m) => [key(m.target_path), m]))
  const skipped = new Set(
    (plan?.changeSet?.entries || plan?.changeSet?.items || [])
      .filter((e) => e?.action === 'skip' && e.targetPath)
      .map((e) => key(e.targetPath))
  )
  return entries.every((e) => {
    const kind = e?.kind || (e?.type === 'mkdir' ? 'dir' : 'file')
    const source = e?.sourcePath || e?.from || e?.source
    const target = e?.targetPath || e?.to || e?.target
    const ledger = manifestByPath.get(key(target))
    if (!source || !target || !hasKind(sourceRoot, source, kind, ledger?.file_size)) return false
    if (!active || skipped.has(key(target))) return true
    const size =
      ledger?.deploy_method !== 'candidate' && !requiresIndependentDeployment(target)
        ? ledger?.file_size
        : undefined
    return hasKind(targetRoot, target, kind, size)
  })
}
