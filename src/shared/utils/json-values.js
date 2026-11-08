import { toPlainJson, toTrimmedString } from './values.js'

// 严格对象：已是对象（数组除外）原样返回；JSON 文本解析出对象才采用，否则返回 fallback。
export function parseJsonObject(value, fallback = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value
  }
  const text = toTrimmedString(value)
  if (!text) {
    return fallback
  }
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

// 数组：已是数组原样返回；JSON 文本解析出数组才采用，否则返回 fallback。
export function parseJsonArray(value, fallback = []) {
  if (Array.isArray(value)) {
    return value
  }
  const text = toTrimmedString(value)
  if (!text) {
    return fallback
  }
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

// 容器：对象和数组都接受，结果是深拷贝（AI 输出用，避免改到原记录）。与 parseJsonObject 不同，数组不会被丢弃。
export function parseJsonContainer(value, fallback = {}) {
  if (value && typeof value === 'object') {
    return toPlainJson(value, fallback)
  }
  const text = toTrimmedString(value)
  if (!text) {
    return fallback
  }
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? toPlainJson(parsed, fallback) : fallback
  } catch {
    return fallback
  }
}
