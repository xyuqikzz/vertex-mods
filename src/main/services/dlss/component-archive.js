import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { openOfflinePackArchive } from '../../ipc/game/vxpack/offlinePackStreaming.js'
import { packageFiles } from './component-catalog.js'
import { fail, safeJoin } from './files.js'

export const MAX_COMPONENT_ARCHIVE_BYTES = 512 * 1024 * 1024
const lockedFiles = new Map(packageFiles.map(file => [file.path, file]))

export async function extractReleaseComponent(file, directory, { signal } = {}) {
  signal?.throwIfAborted()
  const { size } = await fs.stat(file)
  if (!size || size > MAX_COMPONENT_ARCHIVE_BYTES) fail('component_archive_invalid')
  const zip = await openOfflinePackArchive(file)
    .catch(() => fail('component_archive_invalid'))
  try {
    const entries = zip.getEntries()
    if (zip.sizeBytes > MAX_COMPONENT_ARCHIVE_BYTES || entries.length !== lockedFiles.size)
      fail('component_archive_invalid')
    for (const entry of entries) {
      signal?.throwIfAborted()
      const expected = lockedFiles.get(entry.entryName)
      if (!expected || entry.isDirectory || entry.uncompressedSize !== expected.size) fail('component_archive_invalid')
      const target = await safeJoin(directory, expected.path)
      await fs.mkdir(path.dirname(target), { recursive: true })
      const input = await zip.openStream(entry.entryName)
        .catch(() => fail('component_archive_invalid'))
      const hash = createHash('sha256')
      const check = new Transform({ transform(chunk, _encoding, callback) {
        hash.update(chunk)
        callback(null, chunk)
      } })
      await pipeline(input, check, createWriteStream(target, { flags: 'wx' }), { signal })
      if (hash.digest('hex') !== expected.sha256) fail('component_integrity')
    }
    await zip.assertUnchanged()
  } finally {
    zip.close()
  }
}
