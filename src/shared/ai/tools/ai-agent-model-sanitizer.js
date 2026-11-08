import { hasLocalAbsolutePath, redactSensitiveText } from './ai-agent-text-redaction.js'

const SENSITIVE_KEY_PATTERN =
  /(api.?key|token|cookie|secret|password|authorization|auth.?header|session(?!_?ids?$))/i
const PRIVATE_PATH_LIST_KEY_PATTERN = /^(?:private.?paths?|path.?list|paths)$/i
const WINDOWS_ABSOLUTE_PATH_PATTERN = /\b[A-Za-z]:[\\/][^\s"'<>;,，。；、）)\]}]+/g
const UNIX_ABSOLUTE_PATH_PATTERN =
  /(^|[\s:：([{（])((?:\/(?:Users|home|var|tmp|mnt|Volumes))\/[^\s"'<>;,，。；、）)\]}]+)/g

function replaceLocalPaths(text = '') {
  return text
    .replace(WINDOWS_ABSOLUTE_PATH_PATTERN, '[path]')
    .replace(UNIX_ABSOLUTE_PATH_PATTERN, '$1[path]')
}

// 模型输出隐藏本机路径：正文里的路径替换成 [path]，URL 参数值里带路径的整项遮蔽。
export function sanitizeTextForModel(value = '', maxLength = 2000) {
  const sanitized = redactSensitiveText(value, {
    isSensitiveParamValue: hasLocalAbsolutePath,
    transformText: replaceLocalPaths
  })
  return sanitized.length > maxLength ? `${sanitized.slice(0, maxLength)}...` : sanitized
}

export function sanitizeForModel(value, depth = 0, field = '') {
  if (depth > 5) {
    if (!value || typeof value !== 'object') {
      if (typeof value === 'string') {
        return sanitizeTextForModel(value)
      }
      return value
    }
    return undefined
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, ['entries', 'mappings', 'options'].includes(field) ? 200 : 30)
      .map((item) => sanitizeForModel(item, depth + 1))
      .filter((item) => typeof item !== 'undefined')
  }
  if (!value || typeof value !== 'object') {
    if (typeof value === 'string') {
      return sanitizeTextForModel(value, field === 'evidenceContent' ? 8000 : 2000)
    }
    return value
  }

  return Object.entries(value).reduce((result, [key, item]) => {
    if (SENSITIVE_KEY_PATTERN.test(key) || PRIVATE_PATH_LIST_KEY_PATTERN.test(key)) {
      return result
    }
    const normalized = sanitizeForModel(item, depth + 1, key)
    if (typeof normalized !== 'undefined') {
      result[key] = normalized
    }
    return result
  }, {})
}
