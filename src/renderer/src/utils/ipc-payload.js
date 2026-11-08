import { isRef, toRaw } from 'vue'

// 严格入口保留序列化异常；宽容入口才使用接口约定的 fallback。
export function cloneIpcPayload(payload) {
  if (payload === undefined) return undefined
  const text = JSON.stringify(payload, (_key, value) => {
    const unwrapped = isRef(value) ? value.value : value
    return unwrapped && typeof unwrapped === 'object' ? toRaw(unwrapped) : unwrapped
  })
  return JSON.parse(text)
}

export function sanitizeIpcPayload(payload, fallback = {}) {
  try {
    const result = cloneIpcPayload(payload)
    return result === undefined ? fallback : result
  } catch (error) {
    console.error('IPC 参数序列化失败', error)
    return fallback
  }
}
