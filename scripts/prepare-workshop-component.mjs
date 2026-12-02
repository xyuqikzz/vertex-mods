import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import tool from '../src/main/services/workshop/toolManifest.js'

const resources = fileURLToPath(new URL('../resources/workshop/', import.meta.url))
const destination = path.resolve(process.argv[2] || 'artifacts/windows')
const archives = [
  ['DepotDownloader-windows-x64.zip', tool.releaseAsset, tool.archiveSha256, tool.archiveSize],
  ['DepotDownloader-source.zip', tool.releaseAsset.replace(/\.zip$/, '-source.zip'), tool.sourceBundleSha256]
]

const verified = []
for (const [file, name, expected, size] of archives) {
  const bytes = await fs.readFile(path.join(resources, file))
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (sha256 !== expected || (size && bytes.length !== size)) {
    throw new Error(`Steam 创意工坊发布文件与锁定版本不符：${file}`)
  }
  verified.push({ name, bytes, sha256 })
}

await fs.mkdir(destination, { recursive: true })
for (const { name, bytes, sha256 } of verified) {
  await fs.writeFile(path.join(destination, name), bytes)
  await fs.writeFile(path.join(destination, `${name}.sha256`), `${sha256}  ${name}\n`)
  console.log(`${name} — ${bytes.length} bytes`)
}
