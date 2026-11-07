<script setup>
// 页面请求状态（挂在 page-body 里，每个页面一份）。
// 不再用整页黑色遮罩：加载时只在顶部显示一条细进度条，页面照常可用；
// 写操作进行中时用透明层挡住点击防止重复提交；连不上服务器时在页面顶部显示提示条。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { requestManager } from '@renderer/api/index.js'
import router from '@renderer/router/index.js'
import { useAppStore } from '@renderer/store/appStore.js'
import ToolNotice from '@renderer/component/tool-page/ToolNotice.vue'
import ToolIcon from '@renderer/component/tool-page/ToolIcon.vue'
import VxButton from '@renderer/component/vertex-ui/VxButton.vue'

// 300ms 内结束的请求不显示进度条，避免一闪而过。
const SHOW_DELAY_MS = 300
const SLOW_AFTER_MS = 5000
const RECOVERED_VISIBLE_MS = 3000

const appStore = useAppStore()
const pagePath = router.currentRoute.value.path

const pageState = ref({ loading: false, mutating: false, unreachableIds: [] })
const barVisible = ref(false)
const slow = ref(false)
const recovered = ref(false)
const dismissedIds = ref([])

let showTimer = null
let slowTimer = null
let recoveredTimer = null

const hasUnreachable = computed(() => pageState.value.unreachableIds.length > 0)
const offlineVisible = computed(() =>
  pageState.value.unreachableIds.some((id) => !dismissedIds.value.includes(id))
)

function clearLoadingTimers() {
  clearTimeout(showTimer)
  clearTimeout(slowTimer)
  showTimer = null
  slowTimer = null
}

function handleRequestChange(_isLoading, requests) {
  pageState.value = requestManager.getPageState(pagePath, requests)
}

watch(
  () => pageState.value.loading,
  (loading) => {
    clearLoadingTimers()
    if (!loading) {
      barVisible.value = false
      slow.value = false
      return
    }
    showTimer = setTimeout(() => {
      barVisible.value = true
    }, SHOW_DELAY_MS)
    slowTimer = setTimeout(() => {
      slow.value = true
    }, SLOW_AFTER_MS)
  }
)

watch(hasUnreachable, (unreachable, wasUnreachable) => {
  clearTimeout(recoveredTimer)
  if (unreachable) {
    recovered.value = false
    return
  }
  dismissedIds.value = []
  if (!wasUnreachable) return
  recovered.value = true
  recoveredTimer = setTimeout(() => {
    recovered.value = false
  }, RECOVERED_VISIBLE_MS)
})

function dismissOffline() {
  dismissedIds.value = [...pageState.value.unreachableIds]
}

function reloadPage() {
  appStore.reloadCurrentPage()
}

onMounted(() => {
  requestManager.onLoadingChange(handleRequestChange)
})

onUnmounted(() => {
  requestManager.removeLoadingListener(handleRequestChange)
  clearLoadingTimers()
  clearTimeout(recoveredTimer)
})
</script>

<template>
  <transition name="page-status-fade">
    <div v-if="offlineVisible || recovered" class="page-status-notice">
      <ToolNotice v-if="offlineVisible" tone="danger" :title="$t('pageStatus.offlineTitle')">
        {{ $t('pageStatus.offlineDesc') }}
        <template #actions>
          <VxButton variant="secondary" size="sm" @click="reloadPage">
            <ToolIcon name="refresh" :size="14" />
            {{ $t('common.reload') }}
          </VxButton>
          <button
            type="button"
            class="page-status-notice__dismiss"
            :aria-label="$t('pageStatus.dismiss')"
            @click="dismissOffline"
          >
            <ToolIcon name="close" :size="14" />
          </button>
        </template>
      </ToolNotice>
      <ToolNotice v-else tone="success" :title="$t('pageStatus.recovered')" />
    </div>
  </transition>

  <div
    v-if="barVisible"
    class="page-status-bar"
    role="progressbar"
    :aria-label="$t('pageStatus.loading')"
  >
    <span class="page-status-bar__indicator"></span>
  </div>

  <transition name="page-status-fade">
    <div v-if="slow" class="page-status-slow" role="status">
      <span class="page-status-slow__spinner" aria-hidden="true"></span>
      {{ $t('pageStatus.slow') }}
    </div>
  </transition>

  <div v-if="pageState.mutating" class="page-status-blocker" aria-hidden="true"></div>
</template>

<style scoped lang="scss">
.page-status-notice {
  flex: 0 0 auto;
  padding: var(--space-3) max(var(--page-body-padding), var(--space-3)) 0;
  background: var(--color-bg);
}

.page-status-notice__dismiss {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  color: var(--color-text-tertiary);
  background: transparent;
  border: 0;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease-standard);

  &:hover {
    color: var(--color-text);
    background: var(--color-surface-hover);
  }

  &:focus-visible {
    outline: 2px solid var(--color-focus-outline);
    outline-offset: 1px;
  }
}

.page-status-bar {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  z-index: 1001;
  height: 2px;
  overflow: hidden;
  pointer-events: none;
}

.page-status-bar__indicator {
  position: absolute;
  top: 0;
  left: 0;
  width: 40%;
  height: 100%;
  background: var(--color-accent);
  animation: page-status-bar-slide 1.2s var(--ease-standard) infinite;
}

.page-status-slow {
  position: absolute;
  bottom: var(--space-5);
  left: 50%;
  z-index: 950;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: var(--control-height-md);
  padding: 0 14px;
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
  white-space: nowrap;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  box-shadow: var(--shadow-md);
  transform: translateX(-50%);
  pointer-events: none;
}

.page-status-slow__spinner {
  width: 12px;
  height: 12px;
  border: 2px solid var(--color-accent-soft);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: page-status-spin 700ms linear infinite;
}

.page-status-blocker {
  position: absolute;
  inset: 0;
  z-index: 1000;
  cursor: progress;
}

.page-status-fade-enter-active,
.page-status-fade-leave-active {
  transition: opacity var(--duration-base) var(--ease-standard);
}

.page-status-fade-enter-from,
.page-status-fade-leave-to {
  opacity: 0;
}

@keyframes page-status-bar-slide {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(250%);
  }
}

@keyframes page-status-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .page-status-bar__indicator {
    width: 100%;
    opacity: 0.6;
    animation: none;
  }

  .page-status-slow__spinner {
    animation-duration: 2s;
  }
}
</style>
