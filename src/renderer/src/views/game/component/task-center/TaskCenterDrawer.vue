<script setup>
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  isTopVxModal,
  registerVxModal,
  unregisterVxModal,
  VX_MODAL_LAYER
} from '@renderer/component/vertex-ui/modalStack'

// 任务详情抽屉：只覆盖任务中心的白色布局容器（父元素需 position: relative），不盖住整个应用窗口。
// 和 VxModal / VxDrawer 共用层级栈：Esc 关闭、Tab 焦点限制、关闭后焦点回到打开前的元素；
// 抽屉里再打开的确认弹窗在栈顶，Esc 先关确认弹窗。
const props = defineProps({
  modelValue: { type: Boolean, default: false },
  ariaLabel: { type: String, default: '' }
})
const emit = defineEmits(['update:modelValue'])

const drawerId = `task-center-drawer-${Math.random().toString(36).slice(2, 10)}`
const panelRef = ref(null)
let previousFocusedElement = null
let isRegistered = false

function getFocusableElements() {
  if (!panelRef.value) return []
  return Array.from(
    panelRef.value.querySelectorAll(
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((element) => element.offsetParent !== null)
}

function close() {
  if (!isRegistered || !isTopVxModal(drawerId)) return
  emit('update:modelValue', false)
}

function handleOverlayClick(event) {
  if (event.target === event.currentTarget) close()
}

function handleKeydown(event) {
  if (!props.modelValue || !isRegistered || !isTopVxModal(drawerId)) return
  if (event.key === 'Escape') {
    close()
    return
  }
  if (event.key !== 'Tab') return
  const focusable = getFocusableElements()
  if (!focusable.length) {
    event.preventDefault()
    panelRef.value?.focus()
    return
  }
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (!panelRef.value?.contains(document.activeElement)) {
    event.preventDefault()
    ;(event.shiftKey ? last : first).focus()
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

function open() {
  if (isRegistered) return
  previousFocusedElement = typeof document === 'undefined' ? null : document.activeElement
  registerVxModal(drawerId, VX_MODAL_LAYER.BASE)
  isRegistered = true
  nextTick(() => {
    if (isRegistered && isTopVxModal(drawerId)) panelRef.value?.focus()
  })
}

function release() {
  if (!isRegistered) return
  const shouldRestoreFocus = isTopVxModal(drawerId)
  unregisterVxModal(drawerId)
  isRegistered = false
  if (shouldRestoreFocus && previousFocusedElement?.isConnected) previousFocusedElement.focus()
}

watch(
  () => props.modelValue,
  (visible) => (visible ? open() : release()),
  { immediate: true }
)

onMounted(() => document.addEventListener('keydown', handleKeydown))
onUnmounted(() => {
  document.removeEventListener('keydown', handleKeydown)
  release()
})
</script>

<template>
  <Transition name="task-center-drawer">
    <div
      v-if="modelValue"
      class="task-center-drawer"
      role="presentation"
      @click="handleOverlayClick"
    >
      <aside
        ref="panelRef"
        class="task-center-drawer__panel"
        role="dialog"
        aria-modal="true"
        :aria-label="ariaLabel || undefined"
        tabindex="-1"
      >
        <slot></slot>
      </aside>
    </div>
  </Transition>
</template>

<style scoped lang="scss">
.task-center-drawer {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  justify-content: flex-end;
  background: rgba(15, 23, 42, 0.12);
  border-radius: inherit;
}

.task-center-drawer__panel {
  display: flex;
  box-sizing: border-box;
  width: min(520px, 100%);
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--color-surface);
  border-left: 1px solid var(--color-border);
  border-radius: 0 var(--radius-lg) var(--radius-lg) 0;
  box-shadow: -16px 0 40px rgba(15, 23, 42, 0.16);
  outline: none;
}

.task-center-drawer__panel > :deep(*) {
  flex: 1;
  min-width: 0;
}

.task-center-drawer-enter-active,
.task-center-drawer-leave-active {
  transition: background-color var(--duration-base, 0.2s) var(--ease-standard, ease);
}

.task-center-drawer-enter-active .task-center-drawer__panel,
.task-center-drawer-leave-active .task-center-drawer__panel {
  transition:
    transform 0.22s cubic-bezier(0.2, 0, 0, 1),
    opacity 0.18s ease;
}

.task-center-drawer-enter-from,
.task-center-drawer-leave-to {
  background-color: transparent;
}

.task-center-drawer-enter-from .task-center-drawer__panel,
.task-center-drawer-leave-to .task-center-drawer__panel {
  opacity: 0;
  transform: translateX(24px);
}

@media (prefers-reduced-motion: reduce) {
  .task-center-drawer-enter-active .task-center-drawer__panel,
  .task-center-drawer-leave-active .task-center-drawer__panel {
    transition: none;
  }
}
</style>
