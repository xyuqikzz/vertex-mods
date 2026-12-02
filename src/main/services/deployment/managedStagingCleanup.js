import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { parseJsonObject } from '../../../shared/utils/json-values.js'
import { normalizeDeploymentPath } from '../../utils/deploymentPathIdentity.js'
import { isPathInsideOrEqual } from '../../utils/path-boundary.js'
import { SAME_DRIVE_CACHE_ROOT_NAME, normalizeGameIdSegment } from '../downloads/storageContext.js'
import { resolveModSourceLockTargets } from './modSourceFileLock.js'
import { resolveInstallRulePlanFromMetadata } from '../../ipc/game/installRulePlatform.js'

const same = (a, b) => normalizeDeploymentPath(a) === normalizeDeploymentPath(b)
const overlaps = (a, b) => isPathInsideOrEqual(a, b) || isPathInsideOrEqual(b, a)
const absolute = (p) => typeof p === 'string' && path.isAbsolute(p)

// 根目录从已登记游戏和客户端存储策略推导。旧记录自报的 storageContext 不能授予删除权。
export function managedStagingRoots(game, gameDirectories, legacyWorkspace, configuredCacheRoot) {
  if (!game) return []
  const ids = new Set(
    [game.id, game.game_id, game.app_id, game.source_id, game.source_slug, 0]
      .filter((id) => id != null && String(id).trim())
      .map(normalizeGameIdSegment)
      .filter((id) => id && id !== '.' && id !== '..' && path.basename(id) === id)
  )
  // SQLite 的 TEXT 列可能把数值绑定保存为 1910.0，旧安装器用整数目录 1910。
  for (const id of [...ids]) {
    if (/^\d+\.0+$/.test(id)) ids.add(id.slice(0, id.indexOf('.')))
  }
  const roots = new Set()
  if (
    absolute(configuredCacheRoot) &&
    !same(configuredCacheRoot, path.parse(configuredCacheRoot).root)
  ) {
    for (const id of ids) roots.add(path.join(configuredCacheRoot, 'staging', id))
  }
  for (const dir of gameDirectories.filter(absolute)) {
    const drive = path.parse(dir).root
    for (const id of ids) {
      roots.add(path.join(legacyWorkspace(dir), 'staging', id))
      roots.add(path.join(drive, SAME_DRIVE_CACHE_ROOT_NAME, 'staging', id))
    }
  }
  return [...roots]
}

function recordPaths(record) {
  const meta = parseJsonObject(record.metadata_json)
  const plan = resolveInstallRulePlanFromMetadata(meta)
  // 旧版有些计划只在操作中存储源和目标的完整路径。
  const operationPaths = new Set()
  for (const op of Array.isArray(plan.operations) ? plan.operations : []) {
    for (const [file, root] of [
      [op?.sourcePath || op?.from, plan.sourceRoot],
      [op?.targetPath || op?.to, plan.targetRoot]
    ]) {
      if (absolute(file) && !(absolute(root) && isPathInsideOrEqual(root, file)))
        operationPaths.add(file)
    }
  }
  return [
    record.staging_path,
    record.source_root_path,
    record.target_path,
    record.archive_path,
    meta.stagingPath,
    meta.sourceRootPath,
    meta.targetPath,
    meta.archivePath,
    meta.lifecycleStagingRoot,
    plan.sourceRoot,
    plan.lifecycleStagingRoot,
    plan.targetRoot,
    ...operationPaths
  ].filter(absolute)
}

// 路径暂时不存在时解析最近存在的祖先，保留经 junction 引用同一目录的记录。
function physical(file) {
  try {
    return fs.realpathSync.native(file)
  } catch (error) {
    const parent = path.dirname(file)
    if (error.code !== 'ENOENT' || parent === file) throw error
    if (fs.lstatSync(file, { throwIfNoEntry: false })) throw error
    return path.join(physical(parent), path.basename(file))
  }
}

export function hasLiveManifestReference(database, directory) {
  // 只处理仍归属于已安装 Mod 的清单。参数包含目录分隔符，避免相似目录名前缀误判。
  const prefix = path.resolve(directory).replace(/\\/g, '/') + '/'
  return !!database.get(
    `SELECT 1 FROM mod_file_manifest f JOIN mods m ON m.id = f.mod_id
    WHERE instr(lower(replace(f.source_path, char(92), '/')) || '/', lower(?)) = 1
       OR instr(lower(replace(f.target_path, char(92), '/')) || '/', lower(?)) = 1 LIMIT 1`,
    [prefix, prefix]
  )
}

export async function cleanupManagedStaging({
  record,
  directory,
  roots,
  protectedPaths,
  readRecords,
  hasManifestReference,
  relock
}) {
  if (!record?.id || record.install_model === 'bound' || !absolute(directory))
    return { removed: false }
  const candidate = path.resolve(directory)
  const root = roots.find((p) => !same(p, candidate) && isPathInsideOrEqual(p, candidate))
  if (!root || !fs.lstatSync(candidate, { throwIfNoEntry: false })?.isDirectory())
    return { removed: false }
  const metadata = parseJsonObject(record.metadata_json)
  const recorded = [record.staging_path, metadata.stagingPath].filter(Boolean)
  if (!recorded.length || recorded.some((p) => !absolute(p) || !same(p, candidate)))
    return { removed: false }
  const usesCandidate = (p) =>
    absolute(p) && (overlaps(p, candidate) || overlaps(physical(p), candidate))
  if (!same(physical(candidate), candidate) || protectedPaths.some(usesCandidate))
    return { removed: false }
  // 更新后的新记录也参与检查。取证到改名之间保持同步，其他本地任务不能插入新的归属。
  const shared = readRecords().filter((m) => recordPaths(m).some(usesCandidate))
  if (shared.length) {
    for (const m of shared) {
      if (
        m.is_active === 1 &&
        resolveModSourceLockTargets(m).some((target) => usesCandidate(target.path))
      )
        await relock(m)
    }
    return { removed: false }
  }
  if (hasManifestReference?.(candidate)) return { removed: false }
  const original = fs.lstatSync(candidate, { bigint: true })
  if (!original.isDirectory() || !same(physical(candidate), candidate)) return { removed: false }
  const temporary = path.join(path.dirname(candidate), '.vertex-cleanup-' + randomUUID())
  fs.renameSync(candidate, temporary)
  try {
    const moved = fs.lstatSync(temporary, { bigint: true })
    if (
      !same(physical(temporary), temporary) ||
      !moved.isDirectory() ||
      moved.dev !== original.dev ||
      moved.ino !== original.ino
    )
      throw new Error('staging_identity_changed')
    await fs.promises.rm(temporary, { recursive: true })
  } catch (error) {
    if (
      !fs.existsSync(candidate) &&
      same(physical(path.dirname(temporary)), path.dirname(temporary))
    ) {
      fs.renameSync(temporary, candidate)
    }
    throw error
  }
  return { removed: true }
}
