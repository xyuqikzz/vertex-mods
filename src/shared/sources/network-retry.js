const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNABORTED',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
  'ECONNREFUSED',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT'
])
const RETRYABLE_NETWORK_MESSAGES = [
  'aborted',
  'socket hang up',
  'network error',
  'timeout',
  'timed out',
  'connection reset'
]

export function getErrorCode(error) {
  return String(error?.code || '')
    .trim()
    .toUpperCase()
}

export function isTlsHandshakeDisconnectError(error) {
  const message = String(error?.message || '')
    .trim()
    .toLowerCase()
  return message.includes('secure tls connection') && message.includes('disconnected')
}

export function isRetryableRequestError(error) {
  if (!error) return false
  const status = Number(error?.response?.status || error?.status || 0)
  if (Number.isFinite(status) && ([408, 409, 425, 429].includes(status) || status >= 500)) {
    return true
  }
  if (RETRYABLE_NETWORK_CODES.has(getErrorCode(error))) return true
  if (isTlsHandshakeDisconnectError(error)) return true
  const message = String(error?.message || '')
    .trim()
    .toLowerCase()
  return RETRYABLE_NETWORK_MESSAGES.some((keyword) => message.includes(keyword))
}

function toNonNegativeNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(number, 0) : 0
}

export async function runWithRetry(task, options = {}) {
  const maxAttempts = Math.floor(toNonNegativeNumber(options?.retries)) + 1
  const baseDelayMs = toNonNegativeNumber(options?.baseDelayMs)
  const shouldRetry = typeof options?.shouldRetry === 'function' ? options.shouldRetry : () => false
  const onRetry = typeof options?.onRetry === 'function' ? options.onRetry : null

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await task({ attempt, maxAttempts })
    } catch (error) {
      if (attempt >= maxAttempts || !shouldRetry(error)) throw error
      const delayMs = baseDelayMs * attempt
      onRetry?.({ attempt, nextAttempt: attempt + 1, maxAttempts, delayMs, error })
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
    }
  }
}
