import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import archiver from 'archiver'
import { nativeText } from '../services/uiLanguage.js'
import { isPathInside } from './path-boundary.js'
import { openLocalZip, openZipEntryStream } from './zipReader.js'

const MAX_BYTES = 64 * 1024 ** 3
const MAX_ENTRIES = 100_000
const MAX_DIRECTORY_BYTES = 64 * 1024 ** 2
const zipError = (code) => Object.assign(new Error(nativeText(code)), { code })

function readError(error) {
  if (error.code && !String(error.code).startsWith('Z_')) return error
  return Object.assign(zipError('modZipCorrupt'), { cause: error })
}

function relativeName(value) {
  const parts = value.replaceAll('\\', '/').split('/')
  if (
    !parts[0] ||
    parts.some(
      (part) =>
        part === '..' ||
        /[<>:"|?*]/.test(part) ||
        [...part].some((char) => char.charCodeAt(0) < 32) ||
        (part !== '.' && /[. ]$/.test(part)) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    )
  ) {
    throw zipError('modZipUnsafe')
  }
  return parts.filter((part) => part && part !== '.').join('/')
}

async function readDirectory(zip, signal) {
  const entries = []
  const names = new Map()
  let bytes = 0,
    directoryBytes = 0
  if (zip.entryCount > MAX_ENTRIES) throw zipError('modZipLimit')
  await new Promise((resolve, reject) => {
    zip.once('end', resolve)
    zip.once('error', (error) => reject(readError(error)))
    zip.on('entry', (entry) => {
      try {
        signal?.throwIfAborted()
        directoryBytes +=
          46 + entry.fileNameLength + entry.extraFieldLength + entry.fileCommentLength
        if (directoryBytes > MAX_DIRECTORY_BYTES) throw zipError('modZipLimit')
        const entryName = relativeName(entry.fileName)
        const unixType = (entry.externalFileAttributes >>> 16) & 0xf000
        if (
          entry.generalPurposeBitFlag & 1 ||
          (unixType && unixType !== 0x8000 && unixType !== 0x4000)
        ) {
          throw zipError('modZipUnsafe')
        }
        const isDirectory =
          entry.fileName.endsWith('/') ||
          unixType === 0x4000 ||
          (entry.externalFileAttributes & 0x10) !== 0
        bytes += entry.uncompressedSize
        if (!Number.isSafeInteger(bytes) || bytes > MAX_BYTES) throw zipError('modZipLimit')
        if (entryName || !isDirectory) {
          const key = entryName.toLowerCase()
          const previous = names.get(key)
          if (
            !key ||
            (previous && !(isDirectory && previous.isDirectory && previous.entryName === entryName))
          ) {
            throw zipError('modZipUnsafe')
          }
          if (!previous) {
            const item = Object.assign(entry, { entryName, isDirectory })
            names.set(key, item)
            entries.push(item)
          }
        }
        zip.readEntry()
      } catch (error) {
        reject(error)
      }
    })
    zip.readEntry()
  })
  return entries
}

// 逐级创建并核对真正的目录。归档内的目录项也不能让后续写入经过已有的目录联接。
async function ensureOutputDirectory(root, directory) {
  const parts = path.relative(root, directory).split(path.sep).filter(Boolean)
  let current = path.resolve(root)
  for (const part of ['', ...parts]) {
    if (part) {
      current = path.join(current, part)
      try {
        await fsp.mkdir(current)
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
    }
    const stat = await fsp.lstat(current)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw zipError('modZipUnsafe')
  }
}

// 两个安装入口均解压到本次操作独占的暂存目录，清单和内容始终从同一个打开的 ZIP 读取。
export async function withModZip(file, operation, { signal } = {}) {
  signal?.throwIfAborted()
  const { zip } = await openLocalZip(file, MAX_BYTES, () => zipError('modZipLimit')).catch(
    (error) => {
      throw readError(error)
    }
  )
  try {
    const entries = await readDirectory(zip, signal)
    async function extract(entry, root, relative = entry.entryName) {
      signal?.throwIfAborted()
      const target = path.resolve(root, relativeName(relative))
      if (!isPathInside(root, target)) throw zipError('modZipUnsafe')
      if (entry.isDirectory) {
        await ensureOutputDirectory(root, target)
        return target
      }
      await ensureOutputDirectory(root, path.dirname(target))
      const temp = path.join(path.dirname(target), randomUUID() + '.part')
      let size = 0,
        checksum = 0
      const verify = new Transform({
        transform(chunk, encoding, callback) {
          size += chunk.length
          if (size > entry.uncompressedSize) return callback(zipError('modZipCorrupt'))
          checksum = crc32(chunk, checksum)
          callback(null, chunk)
        },
        flush(callback) {
          callback(
            size === entry.uncompressedSize && checksum === entry.crc32
              ? null
              : zipError('modZipCorrupt')
          )
        }
      })
      try {
        const stream = await openZipEntryStream(zip, entry)
        await pipeline(stream, verify, fs.createWriteStream(temp, { flags: 'wx' }), { signal })
        signal?.throwIfAborted()
        await fsp.rename(temp, target)
        return target
      } catch (error) {
        signal?.throwIfAborted()
        throw readError(error)
      } finally {
        await fsp.rm(temp, { force: true })
      }
    }
    return await operation({ entries, extract })
  } finally {
    await new Promise((resolve, reject) => {
      zip.once('close', resolve)
      zip.once('error', reject)
      zip.close()
    })
  }
}

export async function createModZip(source, destination, { signal } = {}) {
  signal?.throwIfAborted()
  const temporary = destination + '.' + randomUUID() + '.part'
  const archive = archiver('zip', { zlib: { level: 6 }, forceZip64: true })
  archive.on('warning', (error) => archive.destroy(error))
  const writing = pipeline(archive, fs.createWriteStream(temporary, { flags: 'wx' }), { signal })
  // 遍历目录也可能先失败，始终收束已经打开的输出流。
  writing.catch(() => {})
  let count = 0,
    bytes = 0
  async function append(full, name) {
    signal?.throwIfAborted()
    if (archive.errored) throw archive.errored
    const stat = await fsp.lstat(full)
    if (++count > MAX_ENTRIES) throw zipError('modZipLimit')
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      const dir = await fsp.opendir(full)
      for await (const item of dir)
        await append(path.join(full, item.name), name ? name + '/' + item.name : item.name)
    } else if (stat.isFile()) {
      bytes += stat.size
      if (bytes > MAX_BYTES) throw zipError('modZipLimit')
      archive.file(full, { name: relativeName(name || path.basename(full)), stats: stat })
    } else {
      throw zipError('modZipUnsafe')
    }
  }
  try {
    await append(source, '')
    await Promise.race([archive.finalize(), writing])
    await writing
    signal?.throwIfAborted()
    if ((await fsp.stat(temporary)).size > MAX_BYTES) throw zipError('modZipLimit')
    await fsp.rename(temporary, destination)
  } finally {
    archive.abort()
    archive.destroy()
    await writing.catch(() => {})
    await fsp.rm(temporary, { force: true })
  }
}
