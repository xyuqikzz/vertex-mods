export function toSafeNumber(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

export function toTrimmedString(value = '') {
  return String(value ?? '').trim()
}

export function toSafeText(value = '', fallback = '') {
  return toTrimmedString(value) || toTrimmedString(fallback)
}

// 依次取值，返回第一个去掉首尾空白后非空的文本。
export function pickFirstText(...values) {
  for (const value of values) {
    const text = toTrimmedString(value)
    if (text) return text
  }
  return ''
}

// 部分存储契约允许非字符串回退值，必须原样保留。
export function toTextOrFallback(value, fallback = '') {
  return toTrimmedString(value) || fallback
}

// null/undefined 才使用回退值；空串和纯空白仍返回空串。
export function toNullishFallbackText(value, fallback = '') {
  return String(value ?? fallback).trim()
}

export function toPlainJson(value, fallback = {}) {
  try {
    const text = JSON.stringify(value ?? fallback)
    return typeof text === 'undefined' ? fallback : JSON.parse(text)
  } catch {
    return fallback
  }
}

export function objectOrEmpty(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}
