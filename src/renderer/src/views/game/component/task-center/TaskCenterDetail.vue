<script setup>
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { VxButton } from '@renderer/component/vertex-ui'
import { ToolIcon } from '@renderer/component/tool-page'
import TaskRecoveryPanel from './TaskRecoveryPanel.vue'
import TaskCenterDiagnostics from './TaskCenterDiagnostics.vue'
import TaskCenterGameTile from './TaskCenterGameTile.vue'
import TaskCenterItems from './TaskCenterItems.vue'
import TaskCenterLogs from './TaskCenterLogs.vue'
import TaskCenterOverview from './TaskCenterOverview.vue'
import TaskCenterComponents from './TaskCenterComponents.vue'
import TaskCenterStatePill from './TaskCenterStatePill.vue'
import {
  deriveTaskStages,
  getPendingComponentItems,
  resolveActionLabelKey,
  resolveTaskStateKey,
  resolveTaskTone
} from './task-center-stages.js'
import { canDiagnoseSourceInstallTask } from '../../../../../../shared/installation/install-failure-recovery.js'

// 详情抽屉内容，规格见 Vertex 项目文档《任务中心列表精细化》第 4 节。
const props = defineProps({
  task: { type: Object, required: true },
  detail: { type: Object, default: () => ({}) },
  loading: { type: Boolean, default: false },
  copying: { type: Boolean, default: false },
  operating: { type: Boolean, default: false }
})

const emit = defineEmits(['action', 'close'])
const { t } = useI18n()
const pendingComponents = computed(() => getPendingComponentItems(props.detail))
const componentsValid = ref(false)
const activeTab = ref('overview')
const idPrefix = `task-center-detail-${Math.random().toString(36).slice(2, 8)}`
const componentsFormId = `${idPrefix}-components`

const itemCount = computed(() =>
  props.task?.kind === 'legacy'
    ? (props.task?.raw?.mods || []).length
    : (props.detail?.items || []).length || Number(props.task?.itemTotal || 0)
)
const logCount = computed(() => (Array.isArray(props.detail?.logs) ? props.detail.logs.length : 0))
const tabs = computed(() => [
  { value: 'overview', label: t('taskCenter.detail.tabs.overview'), count: null },
  { value: 'items', label: t('taskCenter.detail.tabs.items'), count: itemCount.value },
  { value: 'logs', label: t('taskCenter.detail.tabs.logs'), count: logCount.value },
  { value: 'diagnostics', label: t('taskCenter.detail.tabs.diagnostics'), count: null }
])

const stateKey = computed(() => resolveTaskStateKey(props.task, props.detail))
const tone = computed(() => resolveTaskTone(props.task))
const stages = computed(() => deriveTaskStages(props.task, props.detail))
const gameLabel = computed(() => props.task?.gameName || t('taskCenter.unknownGame'))
const sourceLabel = computed(() => props.task?.source?.label || props.task?.source?.key || '')

// 底栏：主按钮只给推进任务的操作（继续授权、重试、继续、暂停、确认组件），其余为次按钮。
const controlAction = computed(() => {
  const actions = Array.isArray(props.task?.actions) ? props.task.actions : []
  const action = ['authorize', 'legacy_open', 'retry', 'resume', 'pause'].find((item) =>
    actions.includes(item)
  )
  // 等待选组件时「重试」由表单提交代替。
  return pendingComponents.value.length && action === 'retry' ? '' : action || ''
})

const secondaryActions = computed(() => {
  const actions = Array.isArray(props.task?.actions) ? props.task.actions : []
  return [
    canDiagnoseSourceInstallTask(props.task) ? 'diagnose' : '',
    actions.includes('view_download') ? 'view_download' : ''
  ].filter(Boolean)
})

const destructiveActions = computed(() => {
  const actions = Array.isArray(props.task?.actions) ? props.task.actions : []
  const result = ['cancel', 'delete'].filter((action) => actions.includes(action))
  if (
    actions.includes('legacy_delete') ||
    (actions.includes('cancel') && !actions.includes('delete'))
  ) {
    result.push('remove')
  }
  return result
})

const showComponents = computed(
  () => activeTab.value === 'overview' && pendingComponents.value.length > 0
)

function stageStatusText(status = '') {
  return t(`taskCenter.stages.${status}`)
}

function selectTab(value) {
  activeTab.value = value
}

function handleTabKeydown(event, index) {
  const keys = { ArrowRight: 1, ArrowLeft: -1, Home: 'first', End: 'last' }
  if (!(event.key in keys)) return
  event.preventDefault()
  const list = tabs.value
  const step = keys[event.key]
  const nextIndex =
    step === 'first'
      ? 0
      : step === 'last'
        ? list.length - 1
        : (index + step + list.length) % list.length
  activeTab.value = list[nextIndex].value
  event.currentTarget.parentElement?.children?.[nextIndex]?.focus()
}

watch(
  () => `${props.task?.kind}:${props.task?.id}`,
  () => {
    activeTab.value = 'overview'
  }
)
</script>

<template>
  <section class="task-center-detail" :aria-busy="loading">
    <header class="task-center-detail__header">
      <div class="task-center-detail__identity">
        <TaskCenterGameTile
          :game-key="task.gameKey"
          :game-name="task.gameName"
          :game-root="task.gameRoot"
          :size="40"
        />
        <div class="task-center-detail__titles">
          <h2>{{ task.title }}</h2>
          <div class="task-center-detail__meta">
            <TaskCenterStatePill :tone="tone">{{
              t(`taskCenter.states.${stateKey}`)
            }}</TaskCenterStatePill>
            <span>{{ gameLabel }}</span>
            <span v-if="sourceLabel" class="task-center-detail__sep" aria-hidden="true"></span>
            <span v-if="sourceLabel">{{ sourceLabel }}</span>
            <template v-if="itemCount > 0">
              <span class="task-center-detail__sep" aria-hidden="true"></span>
              <span>{{ t('taskCenter.detail.itemsCount', { count: itemCount }) }}</span>
            </template>
          </div>
        </div>
        <VxButton
          class="task-center-detail__close"
          variant="ghost"
          size="sm"
          :aria-label="t('taskCenter.actions.close')"
          :title="t('taskCenter.actions.close')"
          @click="emit('close')"
        >
          <ToolIcon name="close" :size="14" />
        </VxButton>
      </div>

      <ol class="task-center-detail__stages" :aria-label="t('taskCenter.stages.label')">
        <li
          v-for="stage in stages"
          :key="stage.key"
          :class="`is-${stage.status}`"
          :aria-current="
            ['current', 'waiting', 'error', 'stopped'].includes(stage.status) ? 'step' : undefined
          "
        >
          <span class="task-center-detail__dot" aria-hidden="true">
            <ToolIcon v-if="stage.status === 'done'" name="check" :size="11" />
            <ToolIcon v-else-if="stage.status === 'error'" name="close" :size="11" />
            <template v-else-if="stage.status === 'waiting'">!</template>
          </span>
          <span class="task-center-detail__stage-name">{{
            t(`taskCenter.stages.${stage.key}`)
          }}</span>
          <span class="task-center-detail__sr">{{ stageStatusText(stage.status) }}</span>
        </li>
      </ol>

      <nav
        class="task-center-detail__tabs"
        :aria-label="t('taskCenter.detail.tabsLabel')"
        role="tablist"
      >
        <button
          v-for="(tab, index) in tabs"
          :id="`${idPrefix}-tab-${tab.value}`"
          :key="tab.value"
          type="button"
          role="tab"
          :aria-selected="activeTab === tab.value"
          :aria-controls="`${idPrefix}-panel`"
          :tabindex="activeTab === tab.value ? 0 : -1"
          :class="{ 'is-active': activeTab === tab.value }"
          @click="selectTab(tab.value)"
          @keydown="handleTabKeydown($event, index)"
        >
          {{ tab.label
          }}<span v-if="tab.count" class="task-center-detail__tab-count">{{ tab.count }}</span>
        </button>
      </nav>
    </header>

    <div
      :id="`${idPrefix}-panel`"
      class="task-center-detail__body vx-ui-scrollbar"
      role="tabpanel"
      :aria-labelledby="`${idPrefix}-tab-${activeTab}`"
    >
      <div v-if="loading" class="task-center-detail__loading" role="status">
        {{ t('taskCenter.detail.loading') }}
      </div>
      <template v-else-if="activeTab === 'overview'">
        <TaskCenterComponents
          v-if="pendingComponents.length"
          :form-id="componentsFormId"
          :items="pendingComponents"
          :operating="operating"
          @validity="componentsValid = $event"
          @submit="emit('action', 'retry', task, { componentSelections: $event })"
        />
        <TaskCenterOverview v-else :task="task" :detail="detail" :stages="stages" />
        <TaskRecoveryPanel v-if="canDiagnoseSourceInstallTask(task)" :key="task.id" :job-id="String(task.id)" />
      </template>
      <TaskCenterItems v-else-if="activeTab === 'items'" :task="task" :detail="detail" />
      <TaskCenterLogs v-else-if="activeTab === 'logs'" :logs="detail.logs || []" />
      <TaskCenterDiagnostics
        v-else-if="activeTab === 'diagnostics'"
        :task="task"
        :detail="detail"
        :copying="copying"
        @action="emit('action', $event, task)"
      />
    </div>

    <footer class="task-center-detail__footer" :aria-label="t('taskCenter.detail.actionsLabel')">
      <div v-if="destructiveActions.length" class="task-center-detail__footer-group">
        <VxButton
          v-for="action in destructiveActions"
          :key="action"
          variant="ghost"
          class="task-center-detail__danger-action"
          :loading="operating"
          @click="emit('action', action, task)"
        >
          {{ t(`taskCenter.actions.${action}`) }}
        </VxButton>
      </div>
      <div class="task-center-detail__footer-group is-end">
        <VxButton
          v-if="task.kind === 'source'"
          variant="ghost"
          :loading="copying"
          @click="emit('action', 'copy_diagnostics', task)"
        >
          {{ t('taskCenter.actions.copy_diagnostics') }}
        </VxButton>
        <VxButton
          v-for="action in secondaryActions"
          :key="action"
          variant="secondary"
          :loading="operating"
          @click="emit('action', action, task)"
        >
          {{ t(`taskCenter.actions.${action}`) }}
        </VxButton>
        <VxButton
          v-if="showComponents"
          type="submit"
          variant="primary"
          :form="componentsFormId"
          :disabled="!componentsValid"
          :loading="operating"
        >
          {{ t('taskCenter.components.submit') }}
        </VxButton>
        <VxButton
          v-else-if="controlAction"
          variant="primary"
          :loading="operating"
          @click="emit('action', controlAction, task)"
        >
          {{ t(`taskCenter.actions.${resolveActionLabelKey(controlAction, task)}`) }}
        </VxButton>
      </div>
    </footer>
  </section>
</template>

<style scoped lang="scss">
.task-center-detail {
  display: flex;
  min-width: 0;
  min-height: 0;
  height: 100%;
  flex-direction: column;
  color: var(--color-text);
  font-family: var(--font-family-base);
  background: var(--color-surface);
}

.task-center-detail__header {
  display: grid;
  flex: 0 0 auto;
  gap: 18px;
  padding: var(--space-5) var(--space-4) 0 var(--space-6);
  border-bottom: 1px solid var(--color-surface-strong);
}

.task-center-detail__identity {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  min-width: 0;
}

.task-center-detail__titles {
  display: grid;
  flex: 1;
  gap: 6px;
  min-width: 0;
}

.task-center-detail__titles h2 {
  display: -webkit-box;
  margin: 0;
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--font-size-lg);
  font-weight: var(--font-weight-semibold);
  line-height: 1.4;
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.task-center-detail__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.task-center-detail__sep {
  width: 3px;
  height: 3px;
  background: var(--color-text-muted);
  border-radius: 50%;
  opacity: 0.6;
}

.task-center-detail__close {
  flex: 0 0 auto;
  width: 32px;
  padding: 0;
}

// 阶段条：带连接线的步骤点。
.task-center-detail__stages {
  display: flex;
  padding: 0;
  margin: 0 var(--space-2) 0 0;
  list-style: none;
}

.task-center-detail__stages li {
  position: relative;
  display: grid;
  flex: 1;
  gap: 6px;
  justify-items: center;
  min-width: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  text-align: center;
}

.task-center-detail__stages li + li::before {
  position: absolute;
  top: 9px;
  right: 50%;
  width: 100%;
  height: 2px;
  background: var(--color-surface-strong);
  content: '';
}

.task-center-detail__stages li:not(.is-todo)::before {
  background: var(--color-success);
}

.task-center-detail__stage-name {
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.task-center-detail__dot {
  position: relative;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  color: var(--color-white);
  font-size: 12px;
  font-weight: var(--font-weight-bold);
  line-height: 1;
  background: var(--color-surface);
  border: 2px solid var(--color-surface-strong);
  border-radius: 50%;
  box-shadow: 0 0 0 3px var(--color-surface);
  box-sizing: border-box;
}

.task-center-detail__stages .is-done .task-center-detail__dot {
  background: var(--color-success);
  border-color: var(--color-success);
}

.task-center-detail__stages .is-current {
  color: var(--color-accent-strong);
  font-weight: var(--font-weight-semibold);

  .task-center-detail__dot {
    border-color: var(--color-accent);

    &::after {
      width: 8px;
      height: 8px;
      background: var(--color-accent);
      border-radius: 50%;
      content: '';
    }
  }
}

.task-center-detail__stages .is-waiting {
  color: var(--color-warning-strong);
  font-weight: var(--font-weight-semibold);

  .task-center-detail__dot {
    background: var(--color-warning);
    border-color: var(--color-warning);
  }
}

.task-center-detail__stages .is-error {
  color: var(--color-danger-strong);
  font-weight: var(--font-weight-semibold);

  .task-center-detail__dot {
    background: var(--color-danger);
    border-color: var(--color-danger);
  }
}

.task-center-detail__stages .is-stopped {
  color: var(--color-text-secondary);
  font-weight: var(--font-weight-semibold);

  .task-center-detail__dot {
    background: var(--color-text-muted);
    border-color: var(--color-text-muted);

    &::after {
      width: 8px;
      height: 2px;
      background: var(--color-white);
      border-radius: 1px;
      content: '';
    }
  }
}

.task-center-detail__sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.task-center-detail__tabs {
  display: flex;
  align-items: center;
  gap: var(--space-5);
  min-height: 40px;
}

.task-center-detail__tabs button {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: stretch;
  padding: 0 2px;
  color: var(--color-text-muted);
  font-family: var(--font-family-base);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
  background: transparent;
  border: 0;
  outline: none;
  cursor: pointer;
}

.task-center-detail__tabs button::after {
  position: absolute;
  right: 0;
  bottom: -1px;
  left: 0;
  height: 2px;
  background: transparent;
  border-radius: 2px;
  content: '';
}

.task-center-detail__tabs button:hover {
  color: var(--color-text);
}

.task-center-detail__tabs button.is-active {
  color: var(--color-accent-strong);
  font-weight: var(--font-weight-semibold);
}

.task-center-detail__tabs button.is-active::after {
  background: var(--color-accent);
}

.task-center-detail__tabs button:focus-visible {
  box-shadow: var(--focus-ring);
}

.task-center-detail__tab-count {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-regular);
  font-variant-numeric: tabular-nums;
}

.task-center-detail__body {
  flex: 1;
  min-height: 0;
  padding: var(--space-5) var(--space-6);
  overflow-y: auto;
}

// 底栏：危险操作在最左，复制诊断、次按钮、主按钮靠右。
.task-center-detail__footer {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  background: var(--color-surface);
  border-top: 1px solid var(--color-surface-strong);
}

// 两组各自不换行；放不下时右侧一组整体换到下一行并靠右，主按钮始终在最右。
.task-center-detail__footer-group {
  display: flex;
  align-items: center;
  gap: var(--space-1);
}

.task-center-detail__footer-group.is-end {
  gap: var(--space-2);
  margin-left: auto;
}

.task-center-detail__danger-action {
  color: var(--color-danger-strong);
}

.task-center-detail__danger-action:hover:not(:disabled) {
  color: var(--color-danger-strong);
  background: var(--color-danger-soft);
}

.task-center-detail__loading {
  display: grid;
  min-height: 240px;
  place-content: center;
  color: var(--color-text-muted);
}
</style>
