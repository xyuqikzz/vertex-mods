import { toTextOrFallback as toSafeText, toSafeNumber } from '../../../../shared/utils/values.js'
import crypto from 'crypto'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import fs from 'fs-extra'
import path from 'path'
import { createModZip, withModZip } from '../../../utils/modZip.js'
import dbInstance from '../../../db/dbInstance.js'
import { nativeText } from '../../../services/uiLanguage.js'
import userPath from '../../../initPath.js'
import {
  deleteLocalModLibraryRecord,
  findLocalModLibraryDuplicate,
  getLocalModLibraryItem,
  insertLocalModLibraryItem,
  listLocalModLibrary,
  markLocalModLibraryDeleted,
  replaceLocalModLibraryEntries,
  resolveGameRow,
  updateLocalModLibraryMeta
} from '../../../db/mods/localModLibrary.js'
import { createSourceInstallTask } from '../source-install-task/orchestrator.js'
import {
  normalizeLocalModInstallTarget,
  resolveLocalModInstallTarget
} from '../local-mod-manager/installTargetService.js'
import {
  analyzeSourcePath,
  createPathFingerprint,
  fileFingerprint,
  isArchivePath,
  scanPathEntries
} from './analyzeService.js'
import { parseJsonArray } from '../../../../shared/utils/json-values.js'

function toSafeObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function normalizeSlash(value = '') {
  return String(value || '').replace(/\\/g, '/').replace(/^\/+/, '')
}

function createLibraryFolderName() {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`
}

function getLibraryRoot(gameId = 0, folderName = '') {
  return path.join(userPath, 'local-mod-library', String(gameId || 'unknown'), folderName)
}

async function copySourceIntoLibrary(sourcePath, sourceType, libraryRoot, fingerprint, signal) {
  const sourceRoot = path.join(libraryRoot, 'source')
  const extractedRoot = path.join(libraryRoot, 'extracted')
  const metaRoot = path.join(libraryRoot, 'meta')
  await fs.ensureDir(sourceRoot)
  await fs.ensureDir(metaRoot)

  const fileName = path.basename(sourcePath)
  if (sourceType === 'folder') {
    await fs.copy(sourcePath, sourceRoot, {
      overwrite: true,
      errorOnExist: false,
      dereference: false
    })
    if ((await createPathFingerprint(sourceRoot, { signal })) !== fingerprint)
      throw new Error(nativeText('localImportChanged'))
    return {
      sourceRoot,
      extractedRoot: '',
      archivedSourcePath: ''
    }
  }

  const targetFile = path.join(sourceRoot, fileName)
  const digest = crypto.createHash('sha1')
  const meter = new Transform({
    transform(chunk, encoding, done) {
      digest.update(chunk)
      done(null, chunk)
    }
  })
  await pipeline(
    fs.createReadStream(sourcePath),
    meter,
    fs.createWriteStream(targetFile, { flags: 'wx' }),
    { signal }
  )
  if (fileFingerprint(fileName, digest.digest('hex')) !== fingerprint)
    throw new Error(nativeText('localImportChanged'))

  if (sourceType === 'archive' && path.extname(targetFile).toLowerCase() === '.zip') {
    await fs.ensureDir(extractedRoot)
    await withModZip(
      targetFile,
      async ({ entries, extract }) => {
        for (const entry of entries) await extract(entry, extractedRoot)
      },
      { signal }
    )
  }

  if (sourceType === 'archive') {
    const original = path.join(metaRoot, `original-archive${path.extname(targetFile)}`)
    await pipeline(
      fs.createReadStream(targetFile),
      fs.createWriteStream(original, { flags: 'wx' }),
      { signal }
    )
  }

  return {
    sourceRoot,
    extractedRoot:
      sourceType === 'archive' && path.extname(targetFile).toLowerCase() === '.zip'
        ? extractedRoot
        : '',
    archivedSourcePath: targetFile
  }
}

async function collectLibraryEntries(sourceRoot = '') {
  const scan = await scanPathEntries(sourceRoot, { limit: 5000 })
  return scan.entries.map((entry) => ({
    relativePath: normalizeSlash(entry.relativePath),
    entryType: entry.entryType,
    sizeBytes: entry.sizeBytes,
    fileHash: entry.fileHash || ''
  }))
}

function resolveCommitSource(payload = {}) {
  const sourcePath =
    toSafeText(payload.sourcePath) ||
    toSafeText(payload.path) ||
    toSafeText(payload.analysis?.path) ||
    toSafeText(payload.item?.path)
  const analysis = toSafeObject(payload.analysis)
  const sourceType =
    toSafeText(payload.importSourceType) ||
    toSafeText(payload.import_source_type) ||
    toSafeText(analysis.sourceType)
  return {
    sourcePath,
    analysis,
    sourceType
  }
}

function normalizeCommitMeta(payload = {}, analysis = {}) {
  return {
    displayName:
      toSafeText(payload.displayName ?? payload.display_name) ||
      toSafeText(analysis.displayName) ||
      toSafeText(analysis.fileName) ||
      '本地 Mod',
    version: toSafeText(payload.version),
    author: toSafeText(payload.author),
    website: toSafeText(payload.website),
    description: toSafeText(payload.description),
    sourcePlatform: toSafeText(payload.sourcePlatform ?? payload.source_platform, 'local'),
    sourceProfile: toSafeText(payload.sourceProfile ?? payload.source_profile, 'default'),
    modType: toSafeText(payload.modType ?? payload.mod_type) || toSafeText(analysis.modType),
    tags: parseJsonArray(payload.tags ?? payload.tags_json),
    metadata: {
      ...(toSafeObject(payload.metadata ?? payload.metadata_json)),
      analyzeSignals: Array.isArray(analysis.signals) ? analysis.signals : [],
      analyzedAt: new Date().toISOString()
    }
  }
}

export async function commitLocalModImport(payload = {}, { signal } = {}) {
  const game = resolveGameRow(payload)
  if (!game?.id) {
    return { success: false, message: nativeText('localImportNoGame') }
  }

  const {
    sourcePath,
    analysis: providedAnalysis,
    sourceType: providedSourceType
  } = resolveCommitSource(payload)
  if (!sourcePath || !(await fs.pathExists(sourcePath))) {
    return { success: false, message: nativeText('localImportMissingSource') }
  }

  const analysis = providedAnalysis?.path
    ? providedAnalysis
    : await analyzeSourcePath(sourcePath, { signal })
  if (!analysis?.success) {
    return { success: false, message: analysis?.message || nativeText('localImportFailed') }
  }

  const importSourceType = providedSourceType || analysis.sourceType
  const sourceFingerprint =
    analysis.fingerprint || (await createPathFingerprint(sourcePath, { signal }))
  const fingerprint = toSafeText(payload.fingerprint) || sourceFingerprint
  const duplicate = findLocalModLibraryDuplicate({ gameId: game.id, fingerprint })
  const conflictStrategy = toSafeText(payload.conflictStrategy ?? payload.conflict_strategy, 'skip')

  if (duplicate && conflictStrategy === 'skip') {
    return {
      success: false,
      code: 'DUPLICATE_LOCAL_MOD',
      message: nativeText('localImportDuplicate'),
      data: {
        duplicate
      }
    }
  }

  const folderName = createLibraryFolderName()
  const libraryRoot = getLibraryRoot(game.id, folderName)
  await fs.ensureDir(libraryRoot)

  try {
    const copied = await copySourceIntoLibrary(
      sourcePath,
      importSourceType,
      libraryRoot,
      sourceFingerprint,
      signal
    )
    const entries = await collectLibraryEntries(copied.sourceRoot)
    const meta = normalizeCommitMeta(payload, analysis)
    const record = {
      gameId: game.id,
      sourcePlatform: meta.sourcePlatform,
      sourceProfile: meta.sourceProfile,
      displayName: meta.displayName,
      fileName: analysis.fileName || path.basename(sourcePath),
      version: meta.version,
      author: meta.author,
      website: meta.website,
      description: meta.description,
      coverPath: toSafeText(payload.coverPath ?? payload.cover_path),
      importSourceType,
      importOriginPath: sourcePath,
      libraryRootPath: libraryRoot,
      fingerprint,
      modType: meta.modType,
      tags: meta.tags,
      metadata: {
        ...meta.metadata,
        sourceRoot: copied.sourceRoot,
        extractedRoot: copied.extractedRoot,
        archivedSourcePath: copied.archivedSourcePath,
        fileCount: entries.filter((entry) => entry.entryType === 'file').length,
        dirCount: entries.filter((entry) => entry.entryType === 'dir').length,
        sizeBytes:
          analysis.sizeBytes ||
          entries.reduce((sum, entry) => sum + toSafeNumber(entry.sizeBytes, 0), 0)
      }
    }
    signal?.throwIfAborted()
    let previousRoot = ''
    const result = dbInstance.transaction(() => {
      const current = findLocalModLibraryDuplicate({ gameId: game.id, fingerprint })
      if (current && conflictStrategy === 'skip') {
        return {
          success: false,
          code: 'DUPLICATE_LOCAL_MOD',
          message: nativeText('localImportDuplicate'),
          data: { duplicate: current }
        }
      }
      if (current && conflictStrategy === 'overwrite') {
        deleteLocalModLibraryRecord(current.id)
        previousRoot = current.library_root_path
      }
      const libraryId = insertLocalModLibraryItem(record)
      replaceLocalModLibraryEntries(libraryId, entries)
      return {
        success: true,
        message: nativeText('localImportSuccess'),
        data: getLocalModLibraryItem(libraryId)
      }
    })
    if (!result.success) await fs.remove(libraryRoot)
    // 旧资产只在新记录和文件清单都提交后回收，且仅清理该游戏库的直属目录。
    if (
      previousRoot &&
      path.dirname(path.resolve(previousRoot)) === path.dirname(libraryRoot) &&
      path.resolve(previousRoot) !== libraryRoot
    ) {
      await fs
        .remove(previousRoot)
        .catch((error) => console.warn('[本地模组库] 旧目录清理失败', error.code))
    }
    return result
  } catch (error) {
    await fs.remove(libraryRoot)
    return {
      success: false,
      code: error?.code,
      message: error?.message || nativeText('localImportFailed')
    }
  }
}

export function listLibrary(payload = {}) {
  return {
    success: true,
    data: listLocalModLibrary(payload)
  }
}

export function getLibraryItem(payload = {}) {
  const item = getLocalModLibraryItem(payload?.id)
  if (!item) {
    return { success: false, message: '本地模组库记录不存在' }
  }
  return { success: true, data: item }
}

export function updateLibraryMeta(payload = {}) {
  const item = getLocalModLibraryItem(payload?.id)
  if (!item) {
    return { success: false, message: '本地模组库记录不存在' }
  }
  updateLocalModLibraryMeta(item.id, {
    ...item,
    ...payload
  })
  return {
    success: true,
    message: '本地模组元数据已更新',
    data: getLocalModLibraryItem(item.id)
  }
}

export async function deleteLibraryItem(payload = {}) {
  const item = getLocalModLibraryItem(payload?.id)
  if (!item) {
    return { success: false, message: '本地模组库记录不存在' }
  }

  if (payload?.deleteFiles === true && item.library_root_path) {
    await fs.remove(item.library_root_path)
    deleteLocalModLibraryRecord(item.id)
  } else {
    markLocalModLibraryDeleted(item.id)
  }

  return {
    success: true,
    message: payload?.deleteFiles === true ? '本地模组资产和记录已删除' : '本地模组记录已移除'
  }
}

async function createArchiveForInstall(item = {}) {
  const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : {}
  const archivedSourcePath = toSafeText(metadata.archivedSourcePath)
  if (archivedSourcePath && await fs.pathExists(archivedSourcePath) && isArchivePath(archivedSourcePath)) {
    return archivedSourcePath
  }

  const sourceRoot = toSafeText(metadata.sourceRoot) || path.join(item.library_root_path, 'source')
  if (!(await fs.pathExists(sourceRoot))) {
    throw new Error('本地模组源文件不存在')
  }

  const metaRoot = path.join(item.library_root_path, 'meta')
  await fs.ensureDir(metaRoot)
  const archivePath = path.join(metaRoot, `install-task-${crypto.randomUUID()}.zip`)
  await createModZip(sourceRoot, archivePath)
  return archivePath
}

export async function createLibraryInstallTask(event, payload = {}) {
  const item = getLocalModLibraryItem(payload?.id ?? payload?.libraryItemId)
  if (!item) {
    return { success: false, message: '本地模组库记录不存在' }
  }

  const archivePath = await createArchiveForInstall(item)
  const explicitInstallTarget = payload?.installTarget && typeof payload.installTarget === 'object'
    ? payload.installTarget
    : item.metadata?.installTarget
  const targetResult = explicitInstallTarget
    ? await normalizeLocalModInstallTarget(
        {
          ...payload,
          installTarget: explicitInstallTarget
        },
        item
      )
    : await resolveLocalModInstallTarget(event, {
        ...payload,
        id: item.id,
        libraryItemId: item.id,
        sourcePath: archivePath,
        gameId: item.game_id,
        sourcePlatform: payload.sourcePlatform ?? item.source_platform,
        profileName: payload.profileName ?? item.source_profile
      })

  if (!targetResult?.success) {
    return {
      success: false,
      code: targetResult?.code || 'local_mod_manual_target_required',
      message: targetResult?.message || '没有匹配到明确安装目标，请选择安装文件夹',
      data: targetResult?.data || {}
    }
  }

  const installTarget = targetResult.data?.installTarget || {}
  const sourcePlatform = toSafeText(payload.sourcePlatform ?? item.source_platform, 'local')
  const profileName = toSafeText(payload.profileName ?? item.source_profile, 'default')
  const sourceModKey = `local:${item.id}:${item.fingerprint || item.display_name}`
  const installPayload = {
    appid: toSafeText(payload.appId ?? payload.appid),
    gameId: item.game_id,
    modId: item.id,
    id: item.id,
    modName: item.display_name,
    name: item.file_name || item.display_name,
    version: item.version,
    fileSize: item.metadata?.sizeBytes || 0,
    sourceType: sourcePlatform,
    sourcePlatform,
    profileName,
    targetProfileName: profileName,
    sourceModKey,
    filePath: archivePath,
    localPath: archivePath,
    manualDownload: true,
    installTarget,
    targetPath: installTarget.targetPath || '',
    targetRelativePath: installTarget.targetRelativePath || '',
    targetBaseType: installTarget.targetBaseType || '',
    metadata: {
      localLibraryItemId: item.id,
      fingerprint: item.fingerprint,
      modType: item.mod_type,
      sourceRoot: item.metadata?.sourceRoot || '',
      extractedRoot: item.metadata?.extractedRoot || '',
      installTarget
    }
  }

  const taskResult = await createSourceInstallTask(event, {
    source: sourcePlatform,
    sourceAdapter: sourcePlatform,
    gameKey: `${sourcePlatform}:${item.game_id}`,
    title: `本地 Mod 安装：${item.display_name}`,
    items: [
      {
        item: {
          id: `local-${item.id}-${Date.now()}`,
          task_name: item.display_name,
          module: '游戏',
          file_type: path.extname(archivePath).replace('.', '') || 'zip',
          filePath: archivePath,
          finalFilePath: archivePath,
          file_size: item.metadata?.sizeBytes || 0,
          sourceType: sourcePlatform,
          sourcePlatform,
          sourceModKey,
          sourceModId: String(item.id),
          sourceFileId: String(item.id),
          gameId: item.game_id,
          targetPath: installTarget.targetPath || '',
          targetRelativePath: installTarget.targetRelativePath || '',
          fun: { type: 0 }
        },
        meta: {
          displayName: item.display_name,
          installPayload,
          installTarget
        }
      }
    ],
    options: {
      autoStart: payload.autoStart === true
    }
  })
  if (taskResult?.success) {
    updateLocalModLibraryMeta(item.id, {
      ...item,
      metadata: {
        ...(item.metadata || {}),
        schemaVersion: 2,
        createdBy: item.metadata?.createdBy || 'local-mod-manager',
        managementMode: 'library_install_task',
        installTarget,
        lastTaskId: taskResult.jobId || '',
        lastTaskCreatedAt: new Date().toISOString()
      }
    })
  }
  return taskResult
}
