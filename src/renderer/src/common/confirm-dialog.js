import { computed, isVNode, ref, shallowRef } from 'vue'

const DEFAULT_DIALOG_WIDTH = 520

const activeOptions = shallowRef(null)
const submitting = ref(false)
let activeDialog = null

function normalizeText(value, fallback = '') {
  const text = String(value ?? fallback ?? '').trim()
  return text || fallback
}

function normalizeTone(options = {}) {
  const explicitTone = normalizeText(options.tone, '')
  if (explicitTone) {
    return ['default', 'danger', 'warning', 'success'].includes(explicitTone)
      ? explicitTone
      : 'default'
  }

  const type = normalizeText(options.type, '').toLowerCase()
  if (type === 'warning') return 'warning'
  if (type === 'success') return 'success'
  if (type === 'danger' || type === 'error') return 'danger'
  if (options.danger || options.okType === 'danger' || options.okButtonProps?.danger) return 'danger'
  return 'default'
}

function normalizeWidth(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.round(value)
  }

  const width = String(value ?? '').trim()
  if (width) return width
  return DEFAULT_DIALOG_WIDTH
}

function normalizeFocusAction(value, tone, showCancel) {
  const action = normalizeText(value, '')
  if (action === 'confirm' || action === 'cancel') return action
  return tone === 'danger' && showCancel ? 'cancel' : 'confirm'
}

function normalizeContent(value) {
  if (value == null || value === '') {
    return { kind: 'text', value: '' }
  }

  if (typeof value === 'function') {
    return { kind: 'render', value }
  }

  if (isVNode(value)) {
    return { kind: 'vnode', value }
  }

  return { kind: 'text', value: String(value) }
}

const content = computed(() => normalizeContent(activeOptions.value?.content))
export const confirmDialogContent = computed(() => content.value.value)
export const confirmDialogContentKind = computed(() => content.value.kind)

export const confirmDialogState = computed(() => {
  const options = activeOptions.value ?? {}
  const tone = normalizeTone(options)
  const showCancel = options.showCancel !== false
  return {
    open: activeOptions.value !== null,
    title: normalizeText(options.title, ''),
    subtitle: normalizeText(options.subtitle, ''),
    description: normalizeText(options.description, ''),
    tone,
    toneLabel: normalizeText(options.toneLabel, ''),
    confirmText: normalizeText(options.okText ?? options.confirmText) || undefined,
    cancelText: normalizeText(options.cancelText) || undefined,
    showCancel,
    loading: submitting.value || Boolean(options.loading),
    disabled: Boolean(options.disabled),
    closeOnMask: Boolean(options.closeOnMask),
    focusAction: normalizeFocusAction(options.focusAction, tone, showCancel),
    details: Array.isArray(options.details) ? options.details.filter(Boolean) : [],
    impacts: Array.isArray(options.impacts) ? options.impacts.filter(Boolean) : [],
    tags: Array.isArray(options.tags) ? options.tags.filter(Boolean) : [],
    width: normalizeWidth(options.width),
    showIcon: options.showIcon !== false && options.icon !== ''
  }
})

export async function handleConfirmAction() {
  const dialog = activeDialog
  if (!dialog || confirmDialogState.value.loading || confirmDialogState.value.disabled) return
  const onOk = activeOptions.value.onOk ?? activeOptions.value.onConfirm
  submitting.value = true
  try {
    if (typeof onOk !== 'function' || (await onOk()) !== false) dialog.finish(true)
  } catch {
    // 校验失败或写入失败时允许在当前弹窗内重试。
  } finally {
    if (activeDialog === dialog) submitting.value = false
  }
}

export function handleCancelAction() {
  const dialog = activeDialog
  if (!dialog || confirmDialogState.value.loading) return
  try {
    activeOptions.value.onCancel?.()
  } catch {
    // 取消回调仅做清理，不中断关闭流程。
  }
  dialog.finish(false)
}

export function confirmDialog(options = {}) {
  activeDialog?.finish(false)
  let settle
  const result = new Promise((resolve) => { settle = resolve })
  const dialog = {
    finish(confirmed) {
      if (activeDialog !== dialog) return
      activeDialog = null
      activeOptions.value = null
      submitting.value = false
      settle(confirmed)
    }
  }
  activeDialog = dialog
  activeOptions.value = options
  return Object.assign(result, {
    destroy: () => dialog.finish(false),
    update(nextOptions = {}) {
      if (activeDialog !== dialog) return
      // 保留文本 getter，使打开的弹窗也能响应界面语言切换。
      activeOptions.value = Object.defineProperties({}, {
        ...Object.getOwnPropertyDescriptors(activeOptions.value),
        ...Object.getOwnPropertyDescriptors(nextOptions)
      })
    }
  })
}
