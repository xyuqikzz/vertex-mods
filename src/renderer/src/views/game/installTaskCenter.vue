<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import DownloadTasksPanel from './component/task-center/DownloadTasksPanel.vue'
import { useDownloadStore } from '@renderer/store/downloadStore.js'
import { standaloneDownloads } from '@shared/tasks/task-center-counts.js'
import PageBody from '@renderer/component/page-body.vue'
import { VxButton, VxConfirmModal } from '@renderer/component/vertex-ui'
import { ToolIcon } from '@renderer/component/tool-page'
import { useMenuName } from '@renderer/hooks/useMenuName.js'
import { useAiPageContextProvider } from '@renderer/composables/ai-page-context-overrides.js'
import { useInstallStore } from '@renderer/store/installStore.js'
import InstallTaskEntry from '@renderer/views/game/component/modDetails/install-task-entry.vue'
import TaskCenterDetail from './component/task-center/TaskCenterDetail.vue'
import TaskCenterDrawer from './component/task-center/TaskCenterDrawer.vue'
import TaskCenterGameTile from './component/task-center/TaskCenterGameTile.vue'
import TaskCenterTable from './component/task-center/TaskCenterTable.vue'
import TaskCenterToolbar from './component/task-center/TaskCenterToolbar.vue'
import {
  TASK_CENTER_VIEWS,
  getTaskCenterViewCount,
  normalizeTaskCenterView
} from './component/task-center/task-center-view-model.js'
import { resolveSourcePlatformLabel } from '@shared/sources/source-platform-registry.js'
import { useTaskCenterQuery } from './component/task-center/useTaskCenterQuery.js'
import { useTaskCenterActions } from './component/task-center/useTaskCenterActions.js'

const DOWNLOAD_VIEWS = Object.freeze(['downloading', 'downloaded'])

const route = useRoute()
const router = useRouter()
const pagePath = route.path
const { t } = useI18n()
const installStore = useInstallStore()

const { setMenuName: setPageMenuName } = useMenuName()
const aiPageContextProvider = useAiPageContextProvider(route)
const sourceLabel = resolveSourcePlatformLabel('vertex', 'Vertex')

const downloadStore = useDownloadStore()
const completedDownloadCount = ref(0)

const taskTab = ref(route.query.tab === 'downloads' ? 'downloads' : 'install')
const downloadView = ref(DOWNLOAD_VIEWS.includes(route.query.dl) ? route.query.dl : 'downloading')

const query = useTaskCenterQuery({ route, t, installStore, publishAiPageContext })
const {
  loading,
  refreshing,
  hasLoaded,
  loadError,
  activeView,
  gameFilter,
  sourceFilter,
  searchText,
  sortMode,
  gamesExpanded,
  page,
  pageSize,
  selectedTask,
  selectedDetail,
  detailOpen,
  detailLoading,
  summary,
  gameIndex,
  visibleGames,
  hiddenGameCount,
  sourceOptions,
  tasks,
  hasListFilters,
  listCount,
  emptyTitle,
  emptyText,
  totalPages,
  selectedTaskId,
  drawerLabel,
  openTask,
  closeDetail,
  clearListFilters,
  previousPage,
  nextPage,
  refreshAll,
  restoreRouteSelection
} = query
const {
  copyingDiagnostics,
  confirmOpen,
  canClearHistory,
  selectedIds,
  operatingIds,
  selectedCount,
  bulkActions,
  selectedOperating,
  toolbarOperationLoading,
  confirmTitle,
  confirmDescription,
  confirmText,
  requestClearHistory,
  requestBulkAction,
  confirmDangerAction,
  handleTaskAction,
  toggleSelection,
  toggleAllSelection,
  clearSelection
} = useTaskCenterActions(query, { t, installStore, selectDownloads, publishAiPageContext })

const downloadingCount = computed(() => standaloneDownloads(downloadStore.downloadList).length)

const statusOptions = computed(() =>
  TASK_CENTER_VIEWS.map((option) => ({
    ...option,
    label: t(`taskCenter.views.${option.value}`),
    count: getTaskCenterViewCount(summary.value, option.value)
  }))
)
const downloadOptions = computed(() => [
  {
    value: 'downloading',
    icon: 'download',
    label: t('taskCenter.views.downloading'),
    count: downloadingCount.value
  },
  {
    value: 'downloaded',
    icon: 'folder',
    label: t('taskCenter.views.downloaded'),
    count: completedDownloadCount.value
  }
])

function syncRouteQuery() {
  const query = { ...route.query, tab: taskTab.value }
  if (taskTab.value === 'downloads') {
    query.dl = downloadView.value
  } else {
    query.view = activeView.value
    if (gameFilter.value) query.game = gameFilter.value
    else delete query.game
    delete query.dl
  }
  delete query.jobId
  delete query.job_id
  delete query.legacyTaskId
  delete query.legacy_task_id
  router.replace({ path: route.path, query })
}

function selectStatus(value) {
  taskTab.value = 'install'
  gameFilter.value = ''
  activeView.value = normalizeTaskCenterView(value)
  syncRouteQuery()
}

function selectGame(key) {
  taskTab.value = 'install'
  activeView.value = 'all'
  gameFilter.value = String(key || '')
  syncRouteQuery()
}

function selectDownloads(value) {
  taskTab.value = 'downloads'
  downloadView.value = DOWNLOAD_VIEWS.includes(value) ? value : 'downloading'
  closeDetail()
  syncRouteQuery()
}

function publishAiPageContext() {
  if (route.path !== pagePath) return
  const currentSummary = summary.value
  return aiPageContextProvider.update({
    displaySource: 'vertex',
    businessSource: 'vertex',
    sourceLabel,
    businessSourceLabel: sourceLabel,
    page: {
      type: 'install_task_center',
      get title() {
        return t('taskCenter.title')
      },
      source: 'vertex',
      displaySource: 'vertex',
      businessSource: 'vertex',
      sourceLabel,
      businessSourceLabel: sourceLabel
    },
    search: {
      keyword: searchText.value.trim(),
      sort: activeView.value,
      page: page.value,
      pageSize,
      selectedIds: selectedIds.value,
      filters: {
        stateGroup: activeView.value,
        gameKey: gameFilter.value,
        source: sourceFilter.value,
        selectedJobId: String(selectedTask.value?.id || ''),
        total: Number(currentSummary.total || 0),
        detailOpen: detailOpen.value
      }
    },
    installTask: {
      activeCount: Number(currentSummary.activeCount || 0),
      attentionCount: Number(currentSummary.attentionCount || 0),
      failedCount: Number(currentSummary.failedCount || 0),
      historyCount: Number(currentSummary.historyCount || 0),
      badgeCount: Number(currentSummary.badgeCount || 0),
      visibleCount: Number(currentSummary.badgeCount || 0)
    },
    sourceState: {
      source: 'vertex',
      status: currentSummary.failedCount > 0 ? 'warning' : 'active',
      get label() {
        return t('taskCenter.title')
      },
      configured: true,
      summary: t('ui.valuePendingValueNeedAction', {
        value1: currentSummary.badgeCount,
        value2: Number(currentSummary.attentionCount || 0) + Number(currentSummary.failedCount || 0)
      })
    }
  })
}

watch(
  () => route.query,
  (query = {}) => {
    if (route.path !== pagePath) return
    const nextTab = query.tab === 'downloads' ? 'downloads' : 'install'
    if (taskTab.value !== nextTab) taskTab.value = nextTab
    if (DOWNLOAD_VIEWS.includes(query.dl) && downloadView.value !== query.dl) {
      downloadView.value = query.dl
    }
    if (nextTab === 'install' && query.view !== undefined) {
      const nextView = normalizeTaskCenterView(query.view)
      if (activeView.value !== nextView) activeView.value = nextView
      const nextGame = String(query.game || '')
      if (gameFilter.value !== nextGame) gameFilter.value = nextGame
    }
  }
)

watch(
  () => [
    route.path,
    route.query.jobId,
    route.query.job_id,
    route.query.legacyTaskId,
    route.query.legacy_task_id
  ],
  async () => {
    await nextTick()
    if (route.path === pagePath) void restoreRouteSelection()
  }
)

onMounted(() => setPageMenuName(() => t('taskCenter.title')))
</script>

<template>
  <PageBody :is-scroll-enabled="false" :padding-num="0">
    <div class="unified-task-center">
      <div class="task-center-shell">
        <nav class="task-center-sidebar" :aria-label="t('taskCenter.nav.label')">
          <div class="task-center-sidebar__title">{{ t('taskCenter.title') }}</div>
          <div class="task-center-sidebar__list vx-ui-scrollbar">
            <div class="task-center-sidebar__group">{{ t('taskCenter.nav.install') }}</div>
            <div
              class="task-center-sidebar__statuses"
              role="group"
              :aria-label="t('taskCenter.nav.install')"
            >
              <button
                v-for="option in statusOptions"
                :key="option.value"
                type="button"
                class="task-center-sidebar__item"
                :class="{
                  'is-active': taskTab === 'install' && !gameFilter && activeView === option.value
                }"
                :aria-pressed="taskTab === 'install' && !gameFilter && activeView === option.value"
                :aria-label="
                  t('taskCenter.nav.count', { label: option.label, count: option.count })
                "
                @click="selectStatus(option.value)"
              >
                <ToolIcon :name="option.icon" :size="16" />
                <span class="task-center-sidebar__name">{{ option.label }}</span>
                <span
                  v-if="option.value === 'needs_action' && option.count > 0"
                  class="task-center-sidebar__dot"
                  aria-hidden="true"
                ></span>
                <span class="task-center-sidebar__count">{{ option.count }}</span>
              </button>
            </div>

            <div class="task-center-sidebar__group">{{ t('taskCenter.nav.downloads') }}</div>
            <div
              class="unified-task-center__tabs"
              role="group"
              :aria-label="t('taskCenter.nav.downloads')"
            >
              <button
                v-for="option in downloadOptions"
                :key="option.value"
                type="button"
                class="task-center-sidebar__item"
                :class="{ 'is-active': taskTab === 'downloads' && downloadView === option.value }"
                :aria-pressed="taskTab === 'downloads' && downloadView === option.value"
                :aria-label="
                  t('taskCenter.nav.count', { label: option.label, count: option.count })
                "
                @click="selectDownloads(option.value)"
              >
                <ToolIcon :name="option.icon" :size="16" />
                <span class="task-center-sidebar__name">{{ option.label }}</span>
                <span class="task-center-sidebar__count">{{ option.count }}</span>
              </button>
            </div>

            <template v-if="gameIndex.length">
              <div class="task-center-sidebar__group">{{ t('taskCenter.nav.games') }}</div>
              <div
                class="task-center-sidebar__games"
                role="group"
                :aria-label="t('taskCenter.nav.games')"
              >
                <button
                  v-for="game in visibleGames"
                  :key="game.key"
                  type="button"
                  class="task-center-sidebar__item"
                  :class="{ 'is-active': taskTab === 'install' && gameFilter === game.key }"
                  :aria-pressed="taskTab === 'install' && gameFilter === game.key"
                  :title="game.name || t('taskCenter.unknownGame')"
                  @click="selectGame(game.key)"
                >
                  <TaskCenterGameTile
                    :game-key="game.key"
                    :game-name="game.name"
                    :game-root="game.root"
                    :size="24"
                  />
                  <span class="task-center-sidebar__name">{{
                    game.name || t('taskCenter.unknownGame')
                  }}</span>
                  <span class="task-center-sidebar__count">{{ game.count }}</span>
                </button>
                <button
                  v-if="hiddenGameCount > 0"
                  type="button"
                  class="task-center-sidebar__item is-more"
                  :aria-expanded="gamesExpanded"
                  @click="gamesExpanded = !gamesExpanded"
                >
                  <span class="task-center-sidebar__name">{{
                    gamesExpanded
                      ? t('taskCenter.nav.lessGames')
                      : t('taskCenter.nav.moreGames', { count: hiddenGameCount })
                  }}</span>
                </button>
              </div>
            </template>
          </div>
          <p class="task-center-sidebar__hint">
            <span
              class="task-center-sidebar__sync"
              :class="{ 'is-busy': refreshing || loading }"
              aria-hidden="true"
            ></span>
            {{ refreshing || loading ? t('taskCenter.nav.syncing') : t('taskCenter.nav.synced') }}
          </p>
        </nav>

        <DownloadTasksPanel
          v-show="taskTab === 'downloads'"
          class="task-center-content"
          :view="downloadView"
          @completed-count="completedDownloadCount = $event"
        />
        <main v-show="taskTab === 'install'" class="task-center-page task-center-content">
          <TaskCenterToolbar
            v-model:search="searchText"
            v-model:source="sourceFilter"
            v-model:sort="sortMode"
            :source-options="sourceOptions"
            :loading="loading || refreshing"
            :operation-loading="toolbarOperationLoading"
            :error-text="loadError"
            :selected-count="selectedCount"
            :bulk-actions="bulkActions"
            :can-clear-history="canClearHistory"
            @refresh="refreshAll"
            @bulk="requestBulkAction"
            @clear-selection="clearSelection"
            @clear-history="requestClearHistory"
          />
          <TaskCenterTable
            :tasks="tasks"
            :active-id="selectedTaskId"
            :selected-ids="selectedIds"
            :operating-ids="operatingIds"
            :loading="loading && !hasLoaded"
            :filtered="hasListFilters"
            :empty-title="emptyTitle"
            :empty-text="emptyText"
            @open="openTask"
            @action="handleTaskAction"
            @toggle-selection="toggleSelection"
            @toggle-all="toggleAllSelection"
            @clear-filters="clearListFilters"
          />

          <footer class="task-center-page__footer">
            <span>{{ t('taskCenter.table.total', { count: listCount }) }}</span>
            <span v-if="totalPages > 1" class="task-center-page__pager">
              <span>{{ t('taskCenter.table.page', { page, total: totalPages }) }}</span>
              <VxButton variant="secondary" size="sm" :disabled="page <= 1" @click="previousPage">
                {{ t('taskCenter.table.prev') }}
              </VxButton>
              <VxButton
                variant="secondary"
                size="sm"
                :disabled="page >= totalPages"
                @click="nextPage"
              >
                {{ t('taskCenter.table.next') }}
              </VxButton>
            </span>
            <span v-else>{{ t('taskCenter.table.priorityHint') }}</span>
          </footer>
        </main>

        <TaskCenterDrawer
          :model-value="detailOpen && Boolean(selectedTask)"
          :aria-label="drawerLabel"
          @update:model-value="$event || closeDetail()"
        >
          <TaskCenterDetail
            v-if="selectedTask"
            :task="selectedTask"
            :detail="selectedDetail"
            :loading="detailLoading"
            :copying="copyingDiagnostics"
            :operating="selectedOperating"
            @action="handleTaskAction"
            @close="closeDetail"
          />
        </TaskCenterDrawer>
      </div>
    </div>

    <VxConfirmModal
      v-model="confirmOpen"
      :title="confirmTitle"
      :description="confirmDescription"
      :confirm-text="confirmText"
      :cancel-text="t('taskCenter.confirm.keep')"
      danger
      :confirm-action="confirmDangerAction"
    />

    <InstallTaskEntry hide-entry />
  </PageBody>
</template>

<style scoped lang="scss">
.unified-task-center {
  width: 100%;
  height: 100%;
  padding: var(--space-5) var(--space-6) var(--space-6);
  overflow: hidden;
  color: var(--color-text);
  font-family: var(--font-family-base);
  background: var(--color-bg);
  box-sizing: border-box;
}

.task-center-shell {
  // 详情抽屉绝对定位在这个容器里，只覆盖布局容器，不盖住整个应用窗口。
  position: relative;
  isolation: isolate;
  display: flex;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
}

// ==================== 侧栏 ====================
.task-center-sidebar {
  display: flex;
  flex: 0 0 232px;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--color-surface-soft);
  border-right: 1px solid var(--color-surface-strong);
}

.task-center-sidebar__title {
  padding: var(--space-5) var(--space-5) var(--space-1);
  color: var(--color-text);
  font-size: var(--font-size-xl);
  font-weight: var(--font-weight-semibold);
}

.task-center-sidebar__list {
  flex: 1;
  min-height: 0;
  padding: 0 var(--space-3) var(--space-3);
  overflow-y: auto;
}

.task-center-sidebar__group {
  padding: 18px 10px 6px;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
}

.task-center-sidebar__statuses,
.unified-task-center__tabs,
.task-center-sidebar__games {
  display: grid;
  gap: 2px;
}

.task-center-sidebar__item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 36px;
  padding: 0 10px;
  color: var(--color-text-secondary);
  font: inherit;
  font-size: 13.5px;
  font-weight: var(--font-weight-medium);
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: var(--radius-md);
  cursor: pointer;
  box-sizing: border-box;
  transition:
    background var(--duration-fast) var(--ease-standard),
    color var(--duration-fast) var(--ease-standard);

  &:hover {
    color: var(--color-text);
    background: var(--color-surface-hover);
  }

  &:focus-visible {
    outline: 2px solid var(--color-accent);
    outline-offset: -2px;
  }

  &.is-active {
    color: var(--color-accent-strong);
    font-weight: var(--font-weight-semibold);
    background: var(--color-accent-soft);
  }

  &.is-more {
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }
}

.task-center-sidebar__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.task-center-sidebar__dot {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  background: var(--color-warning);
  border-radius: 50%;
}

.task-center-sidebar__count {
  flex: 0 0 auto;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-regular);
  font-variant-numeric: tabular-nums;

  .is-active & {
    color: var(--color-accent-strong);
  }
}

.task-center-sidebar__hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: var(--space-3) 22px var(--space-4);
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  border-top: 1px solid var(--color-surface-strong);
}

.task-center-sidebar__sync {
  width: 6px;
  height: 6px;
  background: var(--color-success);
  border-radius: 50%;

  &.is-busy {
    background: var(--color-accent);
  }
}

// ==================== 内容 ====================
.task-center-content {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.task-center-page > .task-center-table {
  flex: 1;
}

.task-center-page__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-6) var(--space-4);
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.task-center-page__pager {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

:deep(.vx-ui-scrollbar::-webkit-scrollbar) {
  width: 7px;
  height: 7px;
}

:deep(.vx-ui-scrollbar::-webkit-scrollbar-button) {
  display: none;
  width: 0;
  height: 0;
}

@media (max-width: 899px) {
  .unified-task-center {
    padding: var(--space-3);
  }

  .task-center-sidebar {
    flex-basis: 196px;
  }

  .task-center-page__footer {
    padding-inline: var(--space-4);
  }
}

@media (max-width: 759px) {
  .task-center-shell {
    flex-direction: column;
  }

  .task-center-sidebar {
    flex: 0 0 auto;
    border-right: 0;
    border-bottom: 1px solid var(--color-surface-strong);
  }

  .task-center-sidebar__title,
  .task-center-sidebar__hint,
  .task-center-sidebar__group,
  .task-center-sidebar__games {
    display: none;
  }

  .task-center-sidebar__list {
    display: flex;
    gap: var(--space-1);
    padding: var(--space-2);
    overflow-x: auto;
    overflow-y: hidden;
  }

  .task-center-sidebar__statuses,
  .unified-task-center__tabs {
    display: flex;
  }

  .task-center-sidebar__item {
    width: auto;
    flex-shrink: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .unified-task-center *,
  .unified-task-center *::before,
  .unified-task-center *::after {
    scroll-behavior: auto !important;
    transition-duration: 1ms !important;
    animation-duration: 1ms !important;
  }
}
</style>
