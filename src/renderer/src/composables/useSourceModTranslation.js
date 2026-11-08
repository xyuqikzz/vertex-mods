import { onScopeDispose, ref, toValue, watch } from 'vue'
import { canTranslateModContent, contentLocale } from '../i18n/content.js'
import { clientI18n } from '../i18n/index.js'
import { uiMessage } from '../i18n/message.js'
import {
  queryCachedTextBatch,
  resolveAiTranslationConfig,
  translateTextBatch,
  translateTextBatchByEdge
} from '../utils/ai-translation.js'
import { waitForUiRender } from '../utils/ui-render.js'

export function mergeTranslationResultMap(resultMap, textState, resolvedState) {
  if (!(resultMap instanceof Map) || !resultMap.size) return 0
  const texts = { ...textState.value }
  const resolved = { ...resolvedState?.value }
  let count = 0
  resultMap.forEach((text, key) => {
    const safeKey = String(key || '').trim()
    if (!safeKey) return
    texts[safeKey] = String(text || '')
    resolved[safeKey] = true
    count++
  })
  textState.value = texts
  if (resolvedState) resolvedState.value = resolved
  return count
}

export function useSourceModTranslation({
  source,
  scene = 'mod_list_card',
  systemConfig,
  enabled,
  getItems,
  buildItems,
  buildSignature,
  textState,
  resolvedState,
  getToken,
  advanceToken,
  inFlightSignature,
  completedSignature,
  loading = ref(false)
}) {
  let generation = 0
  let disposed = false
  // 当前翻译上下文，以及该上下文里进行中的缓存读取和自动翻译。
  // 任务记录自己的 current()：调用方自行推进 token 或上下文失效后，旧任务不再复用。
  let activeContext = null
  let cacheTask = null
  let autoTask = null
  const invalidate = () => {
    generation++
    activeContext = null
    cacheTask = null
    autoTask = null
    inFlightSignature.value = ''
    completedSignature.value = ''
    loading.value = false
  }
  watch(canTranslateModContent, invalidate, { flush: 'sync' })
  onScopeDispose(() => {
    disposed = true
    invalidate()
  })
  function capture() {
    const version = generation
    const token = getToken()
    return () =>
      !disposed && canTranslateModContent() && version === generation && token === getToken()
  }
  const merge = (result) => mergeTranslationResultMap(result, textState, resolvedState)
  const request = (items) => ({ source, scene, systemConfig: toValue(systemConfig), items })
  // 上下文 = 来源、场景、界面语言、翻译配置、列表条目（含原文）；任一变化都算新上下文。
  const buildContextKey = (items) =>
    JSON.stringify([
      source,
      scene,
      contentLocale.value,
      resolveAiTranslationConfig(toValue(systemConfig)),
      items
    ])
  const isLive = (task, key) => !!task && task.key === key && task.current()

  async function hydrate(list = getItems(), context) {
    const items =
      !disposed && canTranslateModContent() && toValue(enabled)
        ? buildItems(Array.isArray(list) ? list : [], context)
        : []
    const key = items.length ? buildContextKey(items) : ''
    if (key && isLive(activeContext, key)) {
      // 同一上下文只刷新缓存：复用进行中的读取，不打断进行中的翻译。
      if (isLive(cacheTask, key)) return cacheTask.promise
    } else {
      // 上下文变化：上一轮结果失效，并释放旧请求占用的签名。
      invalidate()
      advanceToken()
      if (!key) return
      activeContext = { key, current: capture() }
    }
    const current = capture()
    const task = { key, current }
    cacheTask = task
    task.promise = (async () => {
      try {
        const result = await queryCachedTextBatch(request(items))
        if (current()) merge(result)
      } catch (error) {
        console.warn('[来源翻译] 缓存读取失败', source, scene, error)
      } finally {
        if (cacheTask === task) cacheTask = null
      }
    })()
    return task.promise
  }

  async function translate(list = getItems(), context, options = {}) {
    const items = buildItems(list, context, { unresolvedOnly: true })
    if (
      disposed ||
      !canTranslateModContent() ||
      (!options.edgeOnly && !toValue(enabled)) ||
      !items.length
    )
      return 0
    const current = capture()
    const shouldApply = () => current() && (options.shouldApplyResult?.() ?? true)
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null
    const result = await (options.edgeOnly ? translateTextBatchByEdge : translateTextBatch)({
      ...request(items),
      onChunkSettled: onProgress
        ? ({ chunkResultMap }) => {
            if (!shouldApply()) return
            merge(chunkResultMap)
            onProgress()
          }
        : null
    })
    return !onProgress && shouldApply() ? merge(result) : 0
  }

  async function autoTranslate(list = getItems(), context) {
    if (disposed || !canTranslateModContent()) return
    const signature = buildSignature(list, context)
    if (!signature) return
    // 同一签名的自动翻译还在进行：复用，不发第二次请求。
    if (signature === inFlightSignature.value && isLive(autoTask, signature)) {
      return autoTask.promise
    }
    // 只按“是否还有缺失译文”决定要不要翻译：部分失败、译文被清空后都能重试。
    if (!buildItems(list, context, { unresolvedOnly: true }).length) {
      completedSignature.value = signature
      return
    }
    const current = capture()
    const task = { key: signature, current }
    autoTask = task
    inFlightSignature.value = signature
    loading.value = true
    task.promise = (async () => {
      try {
        const count = await translate(list, context, {
          edgeOnly: true,
          shouldApplyResult: () => inFlightSignature.value === signature
        })
        if (
          current() &&
          count > 0 &&
          inFlightSignature.value === signature &&
          !buildItems(list, context, { unresolvedOnly: true }).length
        ) {
          completedSignature.value = signature
        }
      } catch (error) {
        console.warn('[来源翻译] 自动翻译失败', source, scene, error)
      } finally {
        // 只有仍是当前任务时才收尾，旧请求结束不能清掉新请求的签名和加载状态。
        if (autoTask === task) {
          autoTask = null
          if (inFlightSignature.value === signature) inFlightSignature.value = ''
          loading.value = false
        }
      }
    })()
    return task.promise
  }
  return { hydrate, translate, autoTranslate, isCurrent: capture }
}

export function useSourceTranslationActions({
  translation,
  getItems,
  buildItems,
  countUntranslated,
  updateProgress,
  resetProgress,
  pageLoading,
  itemLoading,
  itemKey,
  message
}) {
  const t = (key, params) => clientI18n.i18n.global.t(key, params)
  let pageRun = 0
  const itemRuns = new Map()
  const invalidateActions = () => {
    pageRun++
    itemRuns.clear()
    pageLoading.value = false
    itemLoading.value = {}
    resetProgress()
  }
  watch(canTranslateModContent, invalidateActions, { flush: 'sync' })
  onScopeDispose(invalidateActions)
  async function translatePage() {
    if (pageLoading.value || !canTranslateModContent()) return
    const list = getItems()
    if (!buildItems(list, { unresolvedOnly: true }).length) {
      message.info(uiMessage('ui.modsOnThisPageTranslated'))
      return
    }
    const current = translation.isCurrent()
    const run = ++pageRun
    const total = countUntranslated(list)
    updateProgress(total)
    pageLoading.value = true
    try {
      await waitForUiRender()
      if (!current()) return
      await translation.translate(list, undefined, { onProgress: () => updateProgress(total) })
      if (!current()) return
      const completed = Math.max(total - countUntranslated(list), 0)
      if (completed > 0)
        message.success(
          uiMessage('ui.translatedValueValueModsOnThisPage', { value1: completed, value2: total })
        )
      else message.info(uiMessage('ui.noNewTranslationsForThisPage'))
    } catch (error) {
      if (current())
        message.error(
          uiMessage('ui.couldNotTranslateThisPageValue', {
            value1: String(error?.message || t('tools.unknownError'))
          })
        )
    } finally {
      if (run === pageRun) {
        pageLoading.value = false
        resetProgress()
      }
    }
  }
  async function translateItem(card = {}) {
    if (!canTranslateModContent()) return
    const item = card?.raw || card
    const key = itemKey(item)
    if (!key || itemLoading.value[key] || !buildItems([item], { unresolvedOnly: true }).length)
      return
    const current = translation.isCurrent()
    const run = Symbol()
    itemRuns.set(key, run)
    itemLoading.value = { ...itemLoading.value, [key]: true }
    try {
      const count = await translation.translate([item])
      if (!current()) return
      if (count > 0) message.success(uiMessage('ui.modTranslationComplete'))
      else message.info(uiMessage('ui.noNewTranslationsForThisMod'))
    } catch (error) {
      if (current())
        message.error(
          uiMessage('ui.couldNotTranslateModValue', {
            value1: String(error?.message || t('tools.unknownError'))
          })
        )
    } finally {
      if (itemRuns.get(key) === run) {
        itemRuns.delete(key)
        itemLoading.value = { ...itemLoading.value, [key]: false }
      }
    }
  }
  return { translatePage, translateItem }
}
