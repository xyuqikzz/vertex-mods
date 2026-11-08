// AI 输出共用的 URL 与凭据脱敏规则：模型输出、页面上下文、工具日志、安装时间线都走这里。
// 各入口自己的字段白名单、递归深度、数组上限、路径策略和截断长度不在这里处理。

export const SENSITIVE_URL_PARAM_PATTERN =
  /(api.?key|token|cookie|secret|password|authorization|auth.?header|session|access.?token|refresh.?token|signature|credential|policy|expires|key.?pair.?id|^key$|^sig$)/i
// URL 内部允许 , ; ) 等字符（查询串里很常见），只把结尾的标点留给正文。
const INLINE_URL_PATTERN = /https?:\/\/[^\s"'<>，。；、）]+/gi
const URL_TRAILING_PUNCTUATION_PATTERN = /[.,;:!?)\]}]+$/
const WHOLE_URL_PATTERN = /^https?:\/\/\S+$/i
const SENSITIVE_TEXT_ASSIGNMENT_PATTERN =
  /((?:api.?key|access.?token|refresh.?token|token|cookie|secret|password|authorization(?!\s*[:=]\s*bearer\b)|auth.?header|session|signature|credential|xf_[a-z0-9_]+)\s*[:=]\s*)[^\s&;；]+/gi
const BEARER_TOKEN_PATTERN = /(authorization\s*[:=]\s*bearer\s+)[^\s&;；]+/gi
const WINDOWS_ABSOLUTE_PATH_DETECT_PATTERN = /\b[A-Za-z]:[\\/]/
const UNIX_ABSOLUTE_PATH_DETECT_PATTERN = /(^|[\s:：([{（])\/(?:Users|home|var|tmp|mnt|Volumes)\//
const URL_PLACEHOLDER_PATTERN = /__VERTEX_SAFE_URL_(\d+)__/g
const REDACTED = '[redacted]'

export function hasLocalAbsolutePath(value = '') {
  const text = String(value ?? '')
  return (
    WINDOWS_ABSOLUTE_PATH_DETECT_PATTERN.test(text) || UNIX_ABSOLUTE_PATH_DETECT_PATTERN.test(text)
  )
}

// 参数名或参数值命中敏感词都遮蔽；入口可以再追加自己的判断（例如参数值里带本机路径）。
function isSensitiveUrlParam(key = '', value = '', options = {}) {
  const paramValue = value || ''
  return (
    SENSITIVE_URL_PARAM_PATTERN.test(key) ||
    SENSITIVE_URL_PARAM_PATTERN.test(paramValue) ||
    (typeof options.isSensitiveParamValue === 'function' &&
      options.isSensitiveParamValue(paramValue) === true)
  )
}

export function redactUrlHash(hash = '', options = {}) {
  const text = String(hash || '')
  if (!text || !SENSITIVE_URL_PARAM_PATTERN.test(text)) return hash

  const body = text.startsWith('#') ? text.slice(1) : text
  if (!body) return `#${REDACTED}`

  const questionIndex = body.indexOf('?')
  if (questionIndex < 0 && body.startsWith('/')) return `#${REDACTED}`

  const prefix = questionIndex >= 0 ? body.slice(0, questionIndex) : ''
  const queryText = questionIndex >= 0 ? body.slice(questionIndex + 1) : body
  if (!queryText || (!queryText.includes('=') && !queryText.includes('&'))) {
    return `#${REDACTED}`
  }

  const params = new URLSearchParams(queryText)
  let changed = false
  for (const key of [...params.keys()]) {
    if (isSensitiveUrlParam(key, params.get(key), options)) {
      params.set(key, REDACTED)
      changed = true
    }
  }
  if (!changed) return `#${REDACTED}`

  return `#${prefix ? `${prefix}?` : ''}${params.toString()}`
}

// 解析失败或没有需要遮蔽的内容时原样返回，避免无意义地改写 URL 编码。
export function redactUrl(rawUrl = '', options = {}) {
  try {
    const parsed = new URL(rawUrl)
    let changed = false
    for (const key of [...parsed.searchParams.keys()]) {
      if (isSensitiveUrlParam(key, parsed.searchParams.get(key), options)) {
        parsed.searchParams.set(key, REDACTED)
        changed = true
      }
    }
    if (parsed.hash && SENSITIVE_URL_PARAM_PATTERN.test(parsed.hash)) {
      parsed.hash = redactUrlHash(parsed.hash, options)
      changed = true
    }
    return changed ? parsed.toString() : rawUrl
  } catch {
    return rawUrl
  }
}

// 把正文里的 URL 整段替换掉（结尾标点留在正文里），用于不需要保留链接的输出。
export function replaceInlineUrls(value = '', replacement = '[url]') {
  return String(value ?? '').replace(INLINE_URL_PATTERN, (matched) => {
    const trailing = matched.match(URL_TRAILING_PUNCTUATION_PATTERN)?.[0] || ''
    return `${replacement}${trailing}`
  })
}

export function redactCredentialText(value = '') {
  return String(value ?? '')
    .replace(BEARER_TOKEN_PATTERN, `$1${REDACTED}`)
    .replace(SENSITIVE_TEXT_ASSIGNMENT_PATTERN, `$1${REDACTED}`)
}

/**
 * 整段文本只是一个 URL 时按完整 URL 处理；否则逐个处理正文里的 URL，其余文字做凭据遮蔽。
 * options.isSensitiveParamValue：额外判定需要遮蔽的参数值。
 * options.transformText：入口自己的纯文本处理（例如路径替换），不会作用到 URL 内部。
 */
export function redactSensitiveText(value = '', options = {}) {
  const text = String(value ?? '')
  if (WHOLE_URL_PATTERN.test(text)) {
    return redactUrl(text, options)
  }

  const urls = []
  let result = text.replace(INLINE_URL_PATTERN, (matched) => {
    const trailing = matched.match(URL_TRAILING_PUNCTUATION_PATTERN)?.[0] || ''
    const url = trailing ? matched.slice(0, -trailing.length) : matched
    const placeholder = `__VERTEX_SAFE_URL_${urls.length}__`
    urls.push(redactUrl(url, options))
    return `${placeholder}${trailing}`
  })
  result = redactCredentialText(result)
  if (typeof options.transformText === 'function') {
    result = String(options.transformText(result) ?? '')
  }
  return result.replace(URL_PLACEHOLDER_PATTERN, (placeholder, index) => {
    const url = urls[Number(index)]
    return typeof url === 'string' ? url : placeholder
  })
}
