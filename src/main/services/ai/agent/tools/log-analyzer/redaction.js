// 日志结果的敏感字段、URL 与路径脱敏。
import { toSafeText } from './values.js'
import { redactToolText, summarizeLocalPath } from '../toolTextPrivacy.js'

const SENSITIVE_KEY_PATTERN =
  /api.?key|token|cookie|secret|password|authorization|auth.?header|session/i

const PRIVATE_PATH_KEY_PATTERN =
  /(^|_)(path|paths|file.?path|target.?path|game.?root|root.?path|install.?root|log.?paths?)$/i

const PRIVATE_URL_KEY_PATTERN = /(^|_)(url|download.?url|page.?url|request.?url)$/i

export function sanitizeToolOutput(value, key = '') {
  if (SENSITIVE_KEY_PATTERN.test(key)) {
    return undefined
  }
  if (PRIVATE_URL_KEY_PATTERN.test(key)) {
    return {
      configured: Boolean(toSafeText(value))
    }
  }
  if (PRIVATE_PATH_KEY_PATTERN.test(key)) {
    return summarizeLocalPath(value)
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => sanitizeToolOutput(item))
      .filter((item) => typeof item !== 'undefined')
  }
  if (!value || typeof value !== 'object') {
    return typeof value === 'string' ? redactToolText(value, 800) : value
  }
  const result = {}
  for (const [entryKey, entryValue] of Object.entries(value)) {
    const sanitized = sanitizeToolOutput(entryValue, entryKey)
    if (typeof sanitized !== 'undefined') {
      result[entryKey] = sanitized
    }
  }
  return result
}
