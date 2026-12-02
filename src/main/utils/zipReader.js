import fs from 'node:fs'
import { Readable } from 'node:stream'
import yauzl from 'yauzl'

class LocalArchiveReader extends yauzl.RandomAccessReader {
  constructor(fd, filePath) {
    super()
    this.fd = fd
    this.filePath = filePath
  }
  _readStreamForRange(start, end) {
    return descriptorStream(this.fd, this.filePath, { start, end: end - 1 })
  }
  close(callback) {
    this.closing ||= new Promise((resolve, reject) =>
      fs.close(this.fd, (error) => (error ? reject(error) : resolve()))
    )
    this.closing.then(() => callback(), callback)
  }
}

export function descriptorStream(fd, filePath, options) {
  // 流结束时由归档统一关闭文件描述符。
  return fs.createReadStream(filePath, {
    ...options,
    fd,
    autoClose: false,
    fs: { read: fs.read, close: (_fd, callback) => queueMicrotask(callback) }
  })
}

export async function openLocalZip(filePath, maxBytes, limitError) {
  const fd = await new Promise((resolve, reject) =>
    fs.open(filePath, 'r', (error, value) => (error ? reject(error) : resolve(value)))
  )
  let zip, stat, reader
  try {
    stat = await new Promise((resolve, reject) =>
      fs.fstat(fd, (error, result) => (error ? reject(error) : resolve(result)))
    )
    if (stat.size > maxBytes) throw limitError()
    // 让所有条目读取同一文件描述符，取消单个流时仍由归档持有该描述符。
    reader = new LocalArchiveReader(fd, filePath)
    zip = await new Promise((resolve, reject) =>
      yauzl.fromRandomAccessReader(
        reader,
        stat.size,
        {
          lazyEntries: true,
          autoClose: false,
          validateEntrySizes: true
        },
        (error, result) => (error ? reject(error) : resolve(result))
      )
    )
  } catch (error) {
    await new Promise((resolve) => (reader ? reader.close(resolve) : fs.close(fd, resolve)))
    throw error
  }
  return { fd, zip, stat }
}

export function openZipEntryStream(zip, entry) {
  return new Promise((resolve, reject) => {
    // yauzl 2 的旧式流销毁后不会发出 close，用 Node 流适配 pipeline。
    zip.openReadStream(entry, (error, stream) =>
      error ? reject(error) : resolve(Readable.wrap(stream))
    )
  })
}
