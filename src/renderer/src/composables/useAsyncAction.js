import { computed, onScopeDispose, reactive } from 'vue'

const DEFAULT_KEY = '__default__'
const DEFAULT_DELAY = 200

/**
 * 按钮触发的异步操作状态管理 composable
 * - 防重入：同一个 key 正在执行时，再次触发直接忽略
 * - 按 key 区分：列表行、同一行的多个按钮可以各自显示加载状态
 * - 延迟显示：操作在 delay 内结束就不显示加载态，避免快速操作时闪烁
 * @param {{ delay?: number }} [options]
 */
export function useAsyncAction(options = {}) {
  const delay = Math.max(0, Number(options.delay ?? DEFAULT_DELAY) || 0)
  const running = reactive(new Set())
  const pending = reactive(new Set())
  const timers = new Map()
  let disposed = false

  function normalizeKey(key) {
    return key === undefined || key === null || key === '' ? DEFAULT_KEY : String(key)
  }

  /** 是否正在执行（立即生效，用于防重入或禁用其他按钮） */
  function isRunning(key) {
    return running.has(normalizeKey(key))
  }

  /** 是否显示加载状态（超过 delay 仍未结束才为 true） */
  function isPending(key) {
    return pending.has(normalizeKey(key))
  }

  const anyRunning = computed(() => running.size > 0)

  function settle(key) {
    clearTimeout(timers.get(key))
    timers.delete(key)
    running.delete(key)
    pending.delete(key)
  }

  /**
   * 执行异步操作；同 key 已在执行时返回 undefined 且不调用 task
   * @template T
   * @param {string|number|(() => Promise<T>|T)} keyOrTask
   * @param {() => Promise<T>|T} [task]
   * @returns {Promise<T|undefined>}
   */
  async function run(keyOrTask, task) {
    const action = typeof keyOrTask === 'function' ? keyOrTask : task
    const key = normalizeKey(typeof keyOrTask === 'function' ? undefined : keyOrTask)
    if (typeof action !== 'function' || running.has(key)) return undefined

    running.add(key)
    if (delay === 0) pending.add(key)
    else {
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key)
          if (!disposed && running.has(key)) pending.add(key)
        }, delay)
      )
    }

    try {
      return await action()
    } finally {
      settle(key)
    }
  }

  onScopeDispose(() => {
    disposed = true
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  })

  return { run, isRunning, isPending, anyRunning }
}
