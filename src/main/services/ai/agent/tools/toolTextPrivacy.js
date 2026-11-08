// AI 工具输出共用的路径摘要与整段文本脱敏：URL 整段换成 [url]，本机路径换成 [path]，再遮蔽凭据。
// 各工具自己的字段名单、递归规则和截断长度仍在各自文件里。
import path from 'node:path'
import { toTrimmedString } from '../../../../../shared/utils/values.js'
import {
  redactCredentialText,
  replaceInlineUrls
} from '../../../../../shared/ai/tools/ai-agent-text-redaction.js'
import { sha1Hex } from '../../../../utils/hash.js'

const WINDOWS_PATH_PATTERN = /\b[A-Za-z]:[\\/][^\s"'<>]+/g
const UNIX_PATH_PATTERN = /(^|[\s:：([{（])((?:\/(?:Users|home|var|tmp|mnt|Volumes))\/[^\s"'<>]+)/g

// 工具输出里的 12 位短哈希。
export function hashToolText(value = '') {
  return sha1Hex(value, 12)
}

// 同一路径（忽略大小写、相对写法）在各工具里得到相同的标识；空路径返回空串。
export function hashLocalPath(value = '') {
  const text = toTrimmedString(value)
  return text ? hashToolText(path.resolve(text).toLowerCase()) : ''
}

export function summarizeLocalPath(value = '') {
  const text = toTrimmedString(value)
  if (!text) {
    return { configured: false }
  }
  return {
    configured: true,
    basename: path.basename(text),
    pathHash: hashLocalPath(text)
  }
}

// 先脱敏再截断；maxLength 为 0 时不截断。
export function redactToolText(value = '', maxLength = 0) {
  const text = redactCredentialText(
    replaceInlineUrls(toTrimmedString(value), '[url]')
      .replace(WINDOWS_PATH_PATTERN, '[path]')
      .replace(UNIX_PATH_PATTERN, '$1[path]')
  )
  return maxLength > 0 && text.length > maxLength ? `${text.slice(0, maxLength)}...` : text
}
