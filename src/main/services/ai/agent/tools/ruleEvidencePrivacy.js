const secretKey =
  /api.?key|token|cookie|secret|password|passwd|credential|authorization|auth.?header|session|private.?key/i
const secretText =
  /(?:\bbearer\s+\S|(?:authorization|api[_-]?key|(?:access|refresh)?[_-]?token|cookie|password|passwd|secret)\s*[:=]|\b(?:sk|ghp)[-_][a-z0-9_-]{12,}|[?&](?:key|token)=|[^\s@]+@[^\s@]+\.[^\s@]+)/i
const privateMessage =
  /authorization|api[_-]?key|cookie|password|passwd|secret|private[_-]?key|access[_-]?token|refresh[_-]?token/i
const privateText =
  /(?:[a-z]:[\\/]|\\\\|(?:^|[\s("'=])\/(?:[^\s/]+\/|[^/\s]+$)|\b[a-z][a-z\d+.-]*:\/\/)/i
const privateKey = /^(?:pathHash|headers|__proto__|constructor|prototype)$|(?:download.?url|^url$)/i
const valueFields = new Set([
  'value',
  'expected',
  'before',
  'after',
  'current',
  'previous',
  'original',
  'default',
  'line'
])

export function sensitiveConfigField(change = {}) {
  return ['pointer', 'key', 'field', 'section', 'line'].some(
    (k) =>
      typeof change[k] === 'string' && (secretKey.test(change[k]) || secretText.test(change[k]))
  )
}

export function isPrivateRuleValue(container, key) {
  return valueFields.has(key) && sensitiveConfigField(container)
}

export function safeEvidenceText(value, maximum = 240) {
  const text = String(value ?? '').trim()
  if (privateMessage.test(text) || secretText.test(text) || privateText.test(text)) return ''
  return text.replace(/\p{Cc}/gu, ' ').slice(0, maximum)
}

export function safeRuleRelativePath(value, maximum = 350) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > maximum ||
    value !== value.trim() ||
    secretText.test(value) ||
    privateText.test(value) ||
    /\p{Cc}/u.test(value)
  )
    return ''
  const relative = value.replace(/\\/g, '/')
  return !relative.startsWith('/') && !relative.split('/').includes('..') ? relative : ''
}

// 所有变形都标记为脱敏或截断。JSON Pointer 是配置字段地址，和文件路径分别处理。
export function projectRuleEvidence(
  input,
  {
    maxNodes = 1200,
    maxDepth = 12,
    maxArray = 40,
    maxKeys = 80,
    maxString = 400,
    maxLength = 18000
  } = {}
) {
  let nodes = 0,
    redacted = false,
    truncated = false
  function visit(value, depth, key) {
    if (++nodes > maxNodes || depth > maxDepth) {
      truncated = true
      return null
    }
    if (typeof value === 'string') {
      const pointer =
        key === 'pointer' &&
        (value === '' || value.startsWith('/')) &&
        !/~(?![01])|\p{Cc}/u.test(value) &&
        !/[a-z]:[\\/]|\\\\|:\/\//i.test(value)
      const label = ['pointer', 'section', 'key', 'field'].includes(key)
      if (
        secretText.test(value) ||
        (!pointer && privateText.test(value)) ||
        (!label &&
          privateMessage.test(value) &&
          !(
            ['path', 'relativePath', 'pattern'].includes(key) &&
            safeRuleRelativePath(value, maxString)
          ))
      ) {
        redacted = true
        return '[redacted]'
      }
      const clean = value.replace(/\p{Cc}/gu, ' ')
      if (clean !== value) redacted = true
      if (clean.length > maxString) truncated = true
      return clean.slice(0, maxString)
    }
    if (!value || typeof value !== 'object') return value
    if (Array.isArray(value)) {
      const out = []
      for (const entry of value) {
        if (out.length >= maxArray || nodes >= maxNodes) {
          truncated = true
          break
        }
        out.push(visit(entry, depth + 1, ''))
      }
      return out
    }
    const out = []
    const sensitive = sensitiveConfigField(value)
    const entries = Object.entries(value)
    if (entries.length > maxKeys) truncated = true
    for (const [name, entry] of entries.slice(0, maxKeys)) {
      if (nodes >= maxNodes) {
        truncated = true
        break
      }
      if (
        privateKey.test(name) ||
        secretKey.test(name) ||
        safeEvidenceText(name, maxString) !== name
      ) {
        redacted = true
        continue
      }
      if (sensitive && valueFields.has(name)) {
        redacted = true
        out.push([name, '[redacted]'])
      } else out.push([name, visit(entry, depth + 1, name)])
    }
    return Object.fromEntries(out)
  }
  let value = visit(input ?? null, 0, '')
  if (JSON.stringify(value).length > maxLength) {
    value = null
    truncated = true
  }
  return { value, redacted, truncated }
}
