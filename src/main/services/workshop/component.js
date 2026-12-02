import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { openOfflinePackArchive } from '../../ipc/game/vxpack/offlinePackStreaming.js'
import { readGithubComponentAsset, resolveGithubComponentRelease } from '../component-release-asset.js'
import { downloadVerifiedFile } from '../dlss/downloads.js'
import { fail, hashFile, safeJoin } from '../dlss/files.js'
import { WORKSHOP_COMPONENT_REQUIRED, workshopComponentErrorCode } from '../../../shared/i18n/workshop-component-messages.js'
import tool from './toolManifest.js'

const toolDirectory = `depotdownloader-${tool.version}`
const executableName = 'DepotDownloader.exe'
const licenseName = 'LICENSE'

function fileIdentity(stat) {
  return stat.isFile() && stat.size === BigInt(tool.executableSize)
    ? `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}`
    : ''
}

async function extractTool(file, stage, signal, report) {
  const stat = await fs.stat(file).catch(() => null)
  if (!stat?.isFile() || stat.size !== tool.archiveSize) fail('component_archive_invalid')
  const archive = await openOfflinePackArchive(file).catch(() => fail('component_archive_invalid'))
  try {
    const executable = archive.getEntry(executableName)
    const license = archive.getEntry(licenseName)
    if (archive.sizeBytes !== tool.archiveSize || archive.getEntries().length !== 2 ||
        executable?.uncompressedSize !== tool.executableSize || !license?.uncompressedSize)
      fail('component_archive_invalid')
    report({ phase: 'verifying' })
    if (await archive.hashFile() !== tool.archiveSha256) fail('component_checksum')
    signal.throwIfAborted()
    report({ phase: 'extracting' })
    for (const name of [executableName, licenseName]) {
      await pipeline(await archive.openStream(name), createWriteStream(path.join(stage, name), { flags: 'wx' }), { signal })
    }
    await archive.assertUnchanged()
    if (await hashFile(path.join(stage, executableName)) !== tool.executableSha256) fail('component_checksum')
  } finally {
    archive.close()
  }
}

export function createWorkshopComponent({ root, appVersion, supported, getRelease, fetcher }) {
  const release = resolveGithubComponentRelease(appVersion, tool.releaseAsset)
  let verification
  let job
  let errorCode = ''

  // 旧版已经解包且校验匹配的工具也位于此目录，升级时可直接复用。
  async function findExecutable() {
    if (!supported) return null
    try {
      const file = await safeJoin(root, `${toolDirectory}/${executableName}`)
      const signature = fileIdentity(await fs.lstat(file, { bigint: true }))
      if (!signature) return null
      if (verification?.signature !== signature) {
        const checked = (async () => await hashFile(file) === tool.executableSha256 &&
          fileIdentity(await fs.lstat(file, { bigint: true })) === signature)()
        verification = { signature, checked }
      }
      return await verification.checked ? file : null
    } catch {
      verification = null
      return null
    }
  }

  async function status() {
    const ready = Boolean(await findExecutable())
    return { version: tool.version, size: tool.archiveSize, supported, ready, progress: job?.progress || null, errorCode: ready ? '' : errorCode }
  }

  function run(action, perform) {
    if (!supported) fail('component_platform_unsupported')
    if (job) {
      if (action === 'download' && job.progress.action === action) return job.promise
      fail('component_busy')
    }
    const current = { controller: new AbortController(), progress: { action, phase: 'checking' } }
    errorCode = ''
    job = current
    current.promise = (async () => {
      const signal = current.controller.signal
      let stage
      try {
        if (!await findExecutable()) {
          signal.throwIfAborted()
          await fs.mkdir(root, { recursive: true })
          const stagePrefix = await safeJoin(root, 'workshop-component-')
          stage = await fs.mkdtemp(stagePrefix)
          const report = progress => { current.progress = { action, ...progress } }
          const file = await perform(stage, signal, report)
          await extractTool(file, stage, signal, report)
          const executable = await safeJoin(root, `${toolDirectory}/${executableName}`)
          const license = await safeJoin(root, `${toolDirectory}/${licenseName}`)
          await fs.mkdir(path.dirname(executable), { recursive: true })
          await fs.rename(path.join(stage, licenseName), license)
          signal.throwIfAborted()
          // 最后原子替换 EXE，此前启动入口只能看到旧文件或缺失状态。
          await fs.rename(path.join(stage, executableName), executable)
          verification = null
        }
      } catch (error) {
        errorCode = signal.aborted ? 'component_cancelled' : workshopComponentErrorCode(error)
        fail(errorCode)
      } finally {
        if (stage) {
          await fs.rm(stage, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
            console.warn('[Steam Workshop] 未能清理本次插件准备的临时目录')
          })
        }
        job = null
      }
      return status()
    })()
    return current.promise
  }

  return {
    releasePage: release.page,
    status,
    cancel: () => job?.controller.abort(),
    async requireExecutable() {
      if (!supported) fail('component_platform_unsupported')
      const file = await findExecutable()
      if (!file) fail(WORKSHOP_COMPONENT_REQUIRED)
      return file
    },
    download: () => run('download', async (stage, signal, onProgress) => {
      if (!release.tag) fail('component_release_missing')
      const source = readGithubComponentAsset(await getRelease(release.api, signal), release, tool.archiveSize)
      if (source.size !== tool.archiveSize || source.sha256 !== tool.archiveSha256) fail('component_release_invalid')
      return downloadVerifiedFile(source, stage, { signal, fetcher, onProgress })
    }),
    import: file => run('import', () => file)
  }
}
