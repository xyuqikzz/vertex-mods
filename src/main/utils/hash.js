import crypto from 'node:crypto'

// SHA-1 十六进制摘要；length > 0 时只取前 length 位（各调用方的长度不同，需显式传入）。
export function sha1Hex(value = '', length = 0) {
  const digest = crypto
    .createHash('sha1')
    .update(String(value || ''))
    .digest('hex')
  return length > 0 ? digest.slice(0, length) : digest
}
