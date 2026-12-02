import path from 'node:path'
import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { readGithubComponentAsset, resolveGithubComponentRelease } from '../component-release-asset.js'
import { packageFiles } from './component-catalog.js'
import { DLSS_PAYLOAD_VERSION } from './swapper-payload.js'
import { atomicWrite, fail, safeJoin } from './files.js'
import { digest, downloadVerifiedFile } from './downloads.js'
import { extractReleaseComponent, MAX_COMPONENT_ARCHIVE_BYTES } from './component-archive.js'

export const DLSS_COMPONENT_ASSET = `vertex-dlss5-${DLSS_PAYLOAD_VERSION}-win-x64.zip`
const identity = digest(JSON.stringify({ version: DLSS_PAYLOAD_VERSION, files: packageFiles.map(({ path, size, sha256 }) => [path, size, sha256]) }))

export function resolveComponentRelease(appVersion) {
  return resolveGithubComponentRelease(appVersion, DLSS_COMPONENT_ASSET)
}

export function readComponentReleaseAsset(response, release) {
  return readGithubComponentAsset(response, release, MAX_COMPONENT_ARCHIVE_BYTES)
}

export function createReleaseDlssComponent({ root, payload, appVersion, supported, getRelease, fetcher }) {
  const release = resolveComponentRelease(appVersion)
  const marker = path.join(root, 'component-active.json')
  let ready = false
  let active = false
  let initialization
  let job

  function initialize() {
    initialization ||= (async () => {
      if (!supported) return
      ready = await payload.verify()
      if (!ready) return
      const installed = await fs.readFile(marker, 'utf8').then(JSON.parse).catch(() => null)
      active = installed?.identity === identity
    })()
    return initialization
  }

  function view() {
    return { version: DLSS_PAYLOAD_VERSION, supported, ready, active, progress: job?.progress || null }
  }

  async function run(action, perform) {
    if (!supported) fail('component_platform_unsupported')
    if (job) fail('component_busy')
    const current = { controller: new AbortController(), progress: { action, phase: 'checking' } }
    job = current
    try {
      await initialize()
      await perform(current.controller.signal, progress => { current.progress = { action, ...progress } })
    } catch (error) {
      if (current.controller.signal.aborted) fail('component_cancelled')
      throw error
    } finally {
      job = null
    }
    return view()
  }

  async function installArchive(file, signal, report) {
    if (ready) return
    await fs.mkdir(root, { recursive: true })
    const stage = await fs.mkdtemp(path.join(root, 'component-stage-'))
    const previous = await safeJoin(root, `component-preserved-${randomUUID()}`)
    let preserved = false
    try {
      report({ phase: 'extracting' })
      await extractReleaseComponent(file, stage, { signal })
      signal.throwIfAborted()
      const directory = await safeJoin(root, path.basename(payload.directory))
      await fs.rm(marker, { force: true })
      try {
        await fs.rename(directory, previous)
        preserved = true
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      try {
        await fs.rename(stage, directory)
      } catch (error) {
        if (preserved) await fs.rename(previous, directory)
        throw error
      }
      ready = true
      active = false
    } finally {
      await fs.rm(stage, { recursive: true, force: true })
    }
  }

  return {
    releasePage: release.page,
    async status() {
      await initialize()
      return view()
    },
    download: () => run('download', async (signal, report) => {
      if (ready) return
      if (!release.tag) fail('component_release_missing')
      const source = readComponentReleaseAsset(await getRelease(release.api, signal), release)
      await fs.mkdir(root, { recursive: true })
      const temp = await fs.mkdtemp(path.join(root, 'component-download-'))
      try {
        const file = await downloadVerifiedFile(source, temp, { signal, fetcher, onProgress: report })
        await installArchive(file, signal, report)
      } finally {
        await fs.rm(temp, { recursive: true, force: true })
      }
    }),
    import: (file) => run('import', (signal, report) => installArchive(file, signal, report)),
    activate: () => run('activate', async () => {
      if (!ready || !(await payload.verify())) {
        ready = active = false
        fail('component_integrity')
      }
      await atomicWrite(marker, JSON.stringify({ identity }))
      active = true
    }),
    cancel() {
      if (job && job.progress.action !== 'activate') job.controller.abort()
    },
    async assertActive() {
      await initialize()
      if (!active) fail('component_activation_required')
      if (!(await payload.verify())) {
        ready = active = false
        await fs.rm(marker, { force: true })
        fail('component_integrity')
      }
      return payload.source()
    }
  }
}
