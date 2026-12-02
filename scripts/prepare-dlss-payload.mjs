import fs from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import archiver from 'archiver'
import release from '../src/main/services/dlss/swapper/payload.json' with { type: 'json' }
import { packageFiles } from '../src/main/services/dlss/component-catalog.js'
import { createSwapperPayload } from '../src/main/services/dlss/swapper-payload.js'
import { atomicWrite, hashFile, safeJoin } from '../src/main/services/dlss/files.js'
import { DLSS_COMPONENT_ASSET } from '../src/main/services/dlss/component-release.js'
import { extractReleaseComponent } from '../src/main/services/dlss/component-archive.js'

const projectRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

async function prepareDlssPayload() {
  const root = path.join(projectRoot, 'artifacts/dlss-package')
  const payload = createSwapperPayload({
    root,
    sevenZip: path.join(projectRoot, 'resources/node/7z.exe')
  })
  if (!(await payload.verify()) && process.env.VERTEX_DLSS_SWAPPER_ARCHIVE) {
    const archive = path.resolve(process.env.VERTEX_DLSS_SWAPPER_ARCHIVE)
    if (
      (await fs.stat(archive)).size !== release.size ||
      (await hashFile(archive)) !== release.sha256
    )
      throw new Error('VERTEX_DLSS_SWAPPER_ARCHIVE 与锁定的 DLSS5 组件包不符')
    await fs.mkdir(path.join(root, 'archives'), { recursive: true })
    const target = path.join(root, 'archives', release.sha256)
    if (archive !== target) await fs.copyFile(archive, target)
  }
  let lastProgress
  await payload.ensure((item) => {
    if (item.code === 'componentProgress') {
      const p = item.params
      const key = `${p.name} ${p.version} ${p.phase} ${p.total ? Math.floor((p.received / p.total) * 10) * 10 + '%' : ''}`
      if (key !== lastProgress) console.log(`[DLSS5 build] ${key}`)
      lastProgress = key
      return
    }
    console.log(`[DLSS5 build] ${item.code}`)
  })
  if (!(await payload.verify())) throw new Error('DLSS5 组件文件校验失败')
  console.log(`[DLSS5 build] verified ${packageFiles.length} independently locked component files`)
  return payload.directory
}

async function buildComponent(output = path.join(projectRoot, 'artifacts/dlss-component')) {
  const directory = await prepareDlssPayload()
  const destination = path.resolve(output)
  await fs.mkdir(destination, { recursive: true })
  const archive = path.join(destination, DLSS_COMPONENT_ASSET)
  const temporary = await safeJoin(destination, `${DLSS_COMPONENT_ASSET}.${randomUUID()}.part`)
  const verification = await fs.mkdtemp(path.join(destination, '.dlss-check-'))
  try {
    const files = await Promise.all(packageFiles.map(async entry => ({
      name: entry.path,
      file: await safeJoin(directory, entry.path)
    })))
    const zip = archiver('zip', { zlib: { level: 6 } })
    for (const entry of files) zip.file(entry.file, { name: entry.name })
    await Promise.all([pipeline(zip, createWriteStream(temporary, { flags: 'wx' })), zip.finalize()])
    await extractReleaseComponent(temporary, verification)
    const checksum = await hashFile(temporary)
    await fs.rename(temporary, archive)
    await atomicWrite(archive + '.sha256', `${checksum}  ${DLSS_COMPONENT_ASSET}\n`)
    console.log(`[DLSS5 build] ${DLSS_COMPONENT_ASSET} · ${(await fs.stat(archive)).size} B · ${checksum}`)
  } finally {
    await fs.rm(temporary, { force: true })
    await fs.rm(verification, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await buildComponent(process.argv[2])
