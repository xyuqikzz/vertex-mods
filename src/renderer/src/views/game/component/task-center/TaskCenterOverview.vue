<script setup>
import { formatDateTime as formatLocalizedDateTime } from '@renderer/utils/format.js'

import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { VxButton, VxProgress } from '@renderer/component/vertex-ui'
import { ToolIcon } from '@renderer/component/tool-page'
import ipcRenderer from '@renderer/common/ipcRenderer.js'
import TaskCenterStatePill from './TaskCenterStatePill.vue'
import { WORKSHOP_COMPONENT_REQUIRED } from '../../../../../../shared/i18n/workshop-component-messages.js'
import {
  isInstallPhaseItem,
  isInstallPhaseTask,
  resolveItemPresentation
} from './task-center-stages.js'

// 概览：状态卡片（含进度）→ 任务项 → 检查结果 → 时间。游戏和来源已在抽屉头部，这里不再重复。
const props = defineProps({
  task: { type: Object, required: true },
  detail: { type: Object, default: () => ({}) },
  stages: { type: Array, default: () => [] }
})
const { t, te, locale } = useI18n()

const failure = computed(() => {
  if (props.detail?.failure && typeof props.detail.failure === 'object') return props.detail.failure
  if (props.task?.raw?.failure && typeof props.task.raw.failure === 'object')
    return props.task.raw.failure
  const raw = String(props.task?.raw?.failure_json || '').trim()
  if (!raw) return {}
  try {
    return JSON.parse(raw) || {}
  } catch {
    return {}
  }
})

const waitingAuthorization = computed(() =>
  Number(props.detail?.nexusAuthorization?.waitingCount || 0)
)
const waitingWorkshop = computed(() => props.task?.failureStage === WORKSHOP_COMPONENT_REQUIRED)

const isCancelled = computed(() => props.task?.stateGroup === 'cancelled')
const stoppedStage = computed(() => props.stages.find((stage) => stage.status === 'stopped'))

const summaryTone = computed(() => {
  if (props.task?.kind !== 'legacy' && isCancelled.value) return 'muted'
  if (waitingWorkshop.value) return 'warning'
  if (failure.value.message || props.task?.stateGroup === 'failed') return 'danger'
  if (props.task?.stateGroup === 'attention') return 'warning'
  if (props.task?.state === 'completed_with_warning') return 'warning'
  if (props.task?.stateGroup === 'completed') return 'success'
  return 'info'
})

// 安装阶段和排队时，标题按当前任务项状态取语言资源（解析安装包 / 部署文件 / 等待其他安装完成…），
// 不用主进程写的中文步骤；下载中保留主进程步骤，里面有来源自己的进度说明。
const QUEUE_ITEM_STATES = ['waiting_install', 'waiting_dependency', 'waiting_artifact']
const activeItemTitle = computed(() => {
  if (props.task?.stateGroup !== 'active' || props.task?.state === 'downloading') return ''
  const current = (props.detail?.items || []).find(
    (item) => isInstallPhaseItem(item) || QUEUE_ITEM_STATES.includes(item?.state)
  )
  const key = current ? `taskCenter.itemStates.${current.state}` : ''
  return key && te(key) ? t(key) : ''
})

// 失败原因、用户操作提示和当前步骤来自主进程，按原文展示；其余说明走语言资源。
const summaryTitle = computed(() => {
  if (waitingWorkshop.value) return t('workshopComponent.taskWaiting')
  if (waitingAuthorization.value > 0) return t('taskCenter.detail.waitingAuthTitle')
  if (failure.value.message) return failure.value.message
  if (props.task?.kind === 'legacy') return t('taskCenter.states.legacy')
  if (isCancelled.value) return t('taskCenter.detail.cancelledTitle')
  if (props.task?.stateGroup === 'completed') return t('taskCenter.detail.completedTitle')
  if (props.task?.stateGroup === 'attention') {
    return props.task.stepText || t('taskCenter.detail.attentionFallback')
  }
  return (
    activeItemTitle.value ||
    props.task?.stepText ||
    t(`taskCenter.states.${props.task?.stateKey || 'unknown'}`)
  )
})

const summaryDescription = computed(() => {
  if (waitingWorkshop.value) return t('workshopComponent.errors.workshop_component_required')
  if (waitingAuthorization.value > 0) {
    return t('taskCenter.detail.waitingAuthText', { count: waitingAuthorization.value })
  }
  if (failure.value.userAction || failure.value.user_action) {
    return failure.value.userAction || failure.value.user_action
  }
  if (props.task?.raw?.error_message) return props.task.raw.error_message
  if (props.task?.kind === 'legacy') return t('taskCenter.detail.legacyText')
  if (isCancelled.value) {
    return stoppedStage.value
      ? t('taskCenter.detail.cancelledAt', {
          stage: t(`taskCenter.stages.${stoppedStage.value.key}`)
        })
      : t('taskCenter.detail.cancelledText')
  }
  if (props.task?.stateGroup === 'completed') {
    const items = props.detail?.items || []
    if (items.length && items.every((item) => item.state === 'file_ready')) {
      return t('taskCenter.detail.fileReady')
    }
    return t('taskCenter.detail.allDone')
  }
  if (props.task?.stateGroup === 'attention') return t('taskCenter.detail.attentionHint')
  if (props.task?.itemTotal > 0) {
    return t('taskCenter.detail.processed', {
      done: props.task.itemCompleted,
      total: props.task.itemTotal
    })
  }
  return t('taskCenter.detail.autoUpdate')
})

const summaryIcon = computed(
  () =>
    ({ success: 'check', warning: 'warning', danger: 'error', muted: 'minus-circle' })[
      summaryTone.value
    ] || (props.task?.stateGroup === 'active' ? 'clock' : 'info')
)

// 卡片里的进度：下载中显示实时百分比；安装阶段没有可信的百分比，显示进行中；
// 完成（含有警告）满格 100%；排队、失败、等待操作、取消不画。
const summaryProgress = computed(() => {
  if (props.task?.kind === 'legacy') return null
  if (props.task?.state === 'completed_with_warning') return { value: 100, tone: 'warning' }
  if (props.task?.stateGroup === 'completed') return { value: 100, tone: 'success' }
  if (isInstallPhaseTask(props.task)) return { value: 0, tone: 'primary', indeterminate: true }
  if (props.task?.stateGroup === 'active' && !['queued', 'waiting'].includes(props.task?.state)) {
    return { value: Number(props.task.progress || 0), tone: 'primary' }
  }
  return null
})

// 简版任务项列表，完整信息在「任务项」页签。标题和版本来自来源平台，按原文展示。
const items = computed(() =>
  (Array.isArray(props.detail?.items) ? props.detail.items : []).map((item, index) => {
    const presentation = resolveItemPresentation(item)
    return {
      id: item.item_id || index,
      title: item.title || `#${index + 1}`,
      dependency: Boolean(item.item_type && item.item_type !== 'main'),
      state: presentation.key,
      tone: presentation.tone,
      icon: presentation.icon
    }
  })
)

function itemStateLabel(state = '') {
  const key = `taskCenter.itemStates.${state}`
  return state && te(key) ? t(key) : state || t('taskCenter.states.unknown')
}

// 时间：开始；结束时间按状态叫「完成 / 失败 / 取消」；用时（进行中为已用时）。
const endLabelKey = computed(
  () =>
    ({
      completed: 'taskCenter.detail.facts.finished',
      failed: 'taskCenter.detail.facts.failedAt',
      cancelled: 'taskCenter.detail.facts.cancelledAt'
    })[props.task?.stateGroup] || ''
)
const endTime = computed(() => (endLabelKey.value ? props.task?.completedAt || '' : ''))
const duration = computed(() => {
  const start = new Date(props.task?.createdAt || 0).getTime()
  if (!Number.isFinite(start) || start <= 0) return null
  if (endTime.value) {
    const end = new Date(endTime.value).getTime()
    return Number.isFinite(end) && end >= start
      ? { labelKey: 'taskCenter.detail.facts.elapsed', ms: end - start }
      : null
  }
  if (props.task?.stateGroup === 'active') {
    return { labelKey: 'taskCenter.detail.facts.running', ms: Math.max(0, Date.now() - start) }
  }
  return null
})

function formatDuration(ms = 0) {
  const total = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) return t('taskCenter.detail.duration.hours', { hours, minutes })
  if (minutes > 0) return t('taskCenter.detail.duration.minutes', { minutes, seconds })
  return t('taskCenter.detail.duration.seconds', { seconds })
}

const downloadedArtifacts = computed(() =>
  (props.detail?.artifacts || []).filter(
    (artifact) => artifact.state === 'downloaded' && artifact.file_path
  )
)

// 检查结果只列需要注意的项（未通过、需确认）；全部通过时只写一句，完整清单在「诊断」页签。
const allChecks = computed(() => {
  const precheckChecks = Array.isArray(props.detail?.precheck?.checks)
    ? props.detail.precheck.checks
    : []
  const healthChecks = Array.isArray(props.detail?.health?.checks) ? props.detail.health.checks : []
  return [...precheckChecks, ...healthChecks].map((check, index) => {
    const status = String(check?.status || '').toLowerCase()
    const tone = ['passed', 'success', 'ok', 'completed'].includes(status)
      ? 'success'
      : ['failed', 'error', 'blocked'].includes(status)
        ? 'danger'
        : ['warning', 'attention', 'pending'].includes(status)
          ? 'warning'
          : 'info'
    return {
      id: check?.key || check?.id || index,
      title:
        check?.title ||
        check?.name ||
        check?.key ||
        t('taskCenter.detail.checkFallback', { index: index + 1 }),
      message: check?.message || check?.summary || '',
      tone,
      statusLabel:
        tone === 'success'
          ? t('taskCenter.detail.checkPassed')
          : tone === 'danger'
            ? t('taskCenter.detail.checkFailed')
            : tone === 'warning'
              ? t('taskCenter.detail.checkWarning')
              : t('taskCenter.detail.checkDone')
    }
  })
})
const checks = computed(() =>
  allChecks.value.filter((check) => ['danger', 'warning'].includes(check.tone)).slice(0, 6)
)
const passedCheckCount = computed(() => allChecks.value.length - checks.value.length)

const checkSectionTitle = computed(() => {
  const hasPrecheck =
    Array.isArray(props.detail?.precheck?.checks) && props.detail.precheck.checks.length > 0
  const hasHealth =
    Array.isArray(props.detail?.health?.checks) && props.detail.health.checks.length > 0
  if (hasPrecheck && hasHealth) return t('taskCenter.detail.checksAll')
  return hasPrecheck ? t('taskCenter.detail.checksPrecheck') : t('taskCenter.detail.checksHealth')
})

function checkIcon(tone = '') {
  return { success: 'check', warning: 'warning', danger: 'error' }[tone] || 'info'
}

function formatTime(value = '') {
  return formatLocalizedDateTime(value || '', {
    locale: locale.value,
    empty: '—',
    positiveOnly: true,
    seconds: true
  })
}
</script>

<template>
  <div class="task-center-overview">
    <section
      class="task-center-overview__summary"
      :class="`task-center-overview__summary--${summaryTone}`"
    >
      <ToolIcon :name="summaryIcon" :size="18" />
      <div>
        <strong>{{ summaryTitle }}</strong>
        <p>{{ summaryDescription }}</p>
        <code v-if="failure.code">{{ failure.code }}</code>
        <div
          v-if="summaryProgress"
          class="task-center-overview__progress"
          :class="`is-${summaryProgress.tone}`"
        >
          <VxProgress
            :value="summaryProgress.value"
            :tone="summaryProgress.tone"
            :indeterminate="summaryProgress.indeterminate"
            :aria-label="
              summaryProgress.indeterminate
                ? t('taskCenter.table.installingLabel', { title: task.title })
                : t('taskCenter.detail.overallProgress', {
                    title: task.title,
                    progress: summaryProgress.value
                  })
            "
          />
          <b v-if="!summaryProgress.indeterminate">{{ summaryProgress.value }}%</b>
        </div>
      </div>
    </section>

    <div v-if="downloadedArtifacts.length" class="task-center-overview__downloads">
      <VxButton
        v-for="artifact in downloadedArtifacts"
        :key="artifact.artifact_key"
        variant="secondary"
        @click="ipcRenderer.send('openSpecifyPath', String(artifact.file_path))"
      >
        {{
          downloadedArtifacts.length > 1
            ? t('taskCenter.detail.openDownloadNamed', { name: artifact.file_name })
            : t('taskCenter.detail.openDownload')
        }}
      </VxButton>
    </div>
    <section v-if="items.length" class="task-center-overview__section">
      <h3>{{ t('taskCenter.detail.itemsTitle') }}</h3>
      <ul class="task-center-overview__items">
        <li v-for="item in items" :key="item.id" :class="`is-${item.tone}`">
          <ToolIcon :name="item.icon" :size="15" />
          <strong :class="{ 'is-main': !item.dependency }" :title="item.title">{{
            item.title
          }}</strong>
          <TaskCenterStatePill v-if="item.dependency" tone="muted">{{
            t('taskCenter.detail.dependency')
          }}</TaskCenterStatePill>
          <em>{{ itemStateLabel(item.state) }}</em>
        </li>
      </ul>
    </section>

    <section v-if="allChecks.length" class="task-center-overview__checks">
      <header>
        <h3>{{ checkSectionTitle }}</h3>
        <span>{{ t('taskCenter.detail.checkCount', { count: allChecks.length }) }}</span>
      </header>
      <p v-if="!checks.length" class="task-center-overview__checks-passed">
        <ToolIcon name="check" :size="15" />{{
          t('taskCenter.detail.checksAllPassed', { count: allChecks.length })
        }}
      </p>
      <p v-else-if="passedCheckCount > 0" class="task-center-overview__checks-note">
        {{ t('taskCenter.detail.checksPassedRest', { count: passedCheckCount }) }}
      </p>
      <ul v-if="checks.length">
        <li v-for="check in checks" :key="check.id" :class="`is-${check.tone}`">
          <ToolIcon :name="checkIcon(check.tone)" :size="15" />
          <div>
            <strong>{{ check.title }}</strong>
            <span v-if="check.message">{{ check.message }}</span>
          </div>
          <em>{{ check.statusLabel }}</em>
        </li>
      </ul>
    </section>

    <section class="task-center-overview__section">
      <h3>{{ t('taskCenter.detail.timeTitle') }}</h3>
      <dl class="task-center-overview__facts">
        <div>
          <dt>{{ t('taskCenter.detail.facts.started') }}</dt>
          <dd>{{ formatTime(task.createdAt) }}</dd>
        </div>
        <div v-if="endTime">
          <dt>{{ t(endLabelKey) }}</dt>
          <dd>{{ formatTime(endTime) }}</dd>
        </div>
        <div v-else>
          <dt>{{ t('taskCenter.detail.facts.updated') }}</dt>
          <dd>{{ formatTime(task.updatedAt) }}</dd>
        </div>
        <div v-if="duration">
          <dt>{{ t(duration.labelKey) }}</dt>
          <dd>{{ formatDuration(duration.ms) }}</dd>
        </div>
      </dl>
    </section>
  </div>
</template>

<style scoped lang="scss">
.task-center-overview {
  display: grid;
  gap: var(--space-5);
}

.task-center-overview__summary {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: var(--space-3);
  padding: var(--space-4);
  color: var(--color-accent-strong);
  background: color-mix(in srgb, var(--color-accent-soft) 40%, var(--color-surface));
  border: 1px solid color-mix(in srgb, var(--color-accent) 22%, transparent);
  border-radius: var(--radius-md);
}

.task-center-overview__summary > .tool-icon {
  margin-top: 2px;
}

.task-center-overview__summary > div {
  display: grid;
  gap: var(--space-2);
  min-width: 0;
}

.task-center-overview__summary strong {
  color: var(--color-text);
  font-size: var(--font-size-md);
}

.task-center-overview__summary p,
.task-center-overview__summary code,
.task-center-overview dl,
.task-center-overview dd,
.task-center-overview h3 {
  margin: 0;
}

.task-center-overview__summary p {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  line-height: var(--line-height-relaxed);
}

.task-center-overview__summary code {
  width: fit-content;
  color: var(--color-text-muted);
  font-family: var(--font-family-mono);
  font-size: var(--font-size-xs);
}

.task-center-overview__summary--success {
  color: var(--color-success-strong);
  background: color-mix(in srgb, var(--color-success-soft) 60%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-success) 22%, transparent);
}

.task-center-overview__summary--warning {
  color: var(--color-warning-strong);
  background: color-mix(in srgb, var(--color-warning-soft) 60%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-warning) 30%, transparent);
}

.task-center-overview__summary--danger {
  color: var(--color-danger-strong);
  background: color-mix(in srgb, var(--color-danger-soft) 60%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-danger) 22%, transparent);
}

.task-center-overview__summary--muted {
  color: var(--color-text-secondary);
  background: var(--color-surface-soft);
  border-color: var(--color-surface-strong);
}

.task-center-overview__progress {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-top: var(--space-1);
}

.task-center-overview__progress :deep(.vx-progress) {
  flex: 1;
  width: auto;
  height: 6px;
}

.task-center-overview__progress b {
  color: var(--color-accent-strong);
  font-size: var(--font-size-sm);
  font-variant-numeric: tabular-nums;
}

.task-center-overview__progress.is-success b {
  color: var(--color-success-strong);
}

.task-center-overview__progress.is-warning b {
  color: var(--color-warning-strong);
}

.task-center-overview__section {
  display: grid;
  gap: 10px;
}

.task-center-overview__section h3 {
  color: var(--color-text);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
}

.task-center-overview__items {
  padding: 0;
  margin: 0;
  overflow: hidden;
  list-style: none;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.task-center-overview__items li {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: 0 14px;
  color: var(--color-info);
  border-bottom: 1px solid var(--color-border);
}

.task-center-overview__items li:last-child {
  border-bottom: 0;
}

.task-center-overview__items li.is-success {
  color: var(--color-success-strong);
}

.task-center-overview__items li.is-danger {
  color: var(--color-danger-strong);
}

.task-center-overview__items li.is-warning {
  color: var(--color-warning-strong);
}

.task-center-overview__items li.is-muted {
  color: var(--color-text-muted);
}

.task-center-overview__items strong {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-regular);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.task-center-overview__items strong.is-main {
  font-weight: var(--font-weight-semibold);
}

.task-center-overview__items em {
  flex: 0 0 auto;
  color: currentColor;
  font-size: var(--font-size-xs);
  font-style: normal;
  white-space: nowrap;
}

.task-center-overview__downloads {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.task-center-overview__downloads :deep(.vx-button) {
  max-width: 100%;
  padding-block: var(--space-2);
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: var(--line-height-base);
}

.task-center-overview__facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px var(--space-6);
}

.task-center-overview__facts div {
  display: grid;
  gap: var(--space-1);
  min-width: 0;
}

.task-center-overview dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.task-center-overview dd {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  overflow-wrap: anywhere;
}

.task-center-overview__checks {
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.task-center-overview__checks header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  background: var(--color-surface-soft);
  border-bottom: 1px solid var(--color-border);
}

.task-center-overview__checks h3 {
  color: var(--color-text);
  font-size: var(--font-size-sm);
}

.task-center-overview__checks header span {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.task-center-overview__checks ul {
  padding: 0;
  margin: 0;
  list-style: none;
}

.task-center-overview__checks-passed,
.task-center-overview__checks-note {
  margin: 0;
  padding: var(--space-3) var(--space-4);
  font-size: var(--font-size-sm);
}

.task-center-overview__checks-passed {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--color-success-strong);
}

.task-center-overview__checks-note {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  border-bottom: 1px solid var(--color-border);
}

.task-center-overview__checks li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-3);
  min-height: 48px;
  padding: var(--space-2) var(--space-4);
  color: var(--color-info);
  border-bottom: 1px solid var(--color-border);
}

.task-center-overview__checks li:last-child {
  border-bottom: 0;
}

.task-center-overview__checks li.is-success {
  color: var(--color-success-strong);
}

.task-center-overview__checks li.is-warning {
  color: var(--color-warning-strong);
}

.task-center-overview__checks li.is-danger {
  color: var(--color-danger-strong);
}

.task-center-overview__checks li > div {
  display: grid;
  gap: var(--space-1);
  min-width: 0;
}

.task-center-overview__checks li strong {
  overflow: hidden;
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-center-overview__checks li span,
.task-center-overview__checks li em {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  font-style: normal;
}

.task-center-overview__checks li em {
  color: currentColor;
  white-space: nowrap;
}

@media (max-width: 520px) {
  .task-center-overview__facts {
    grid-template-columns: 1fr;
  }
}
</style>
