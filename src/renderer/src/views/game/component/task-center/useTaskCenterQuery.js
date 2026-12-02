import ipcRenderer, { invokeSafe } from '@renderer/common/ipcRenderer.js'
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { $message } from '@renderer/common/message.js'
import { useIpc } from '@renderer/hooks/useIpc.js'
import { setTaskCenterLibraryGames } from './task-center-game-art.js'
import {
  describeTaskError,
  adaptSourceInstallTask,
  buildTaskCenterViewModels,
  getTaskCenterViewCount,
  mergeInstallTaskSummary,
  normalizeTaskCenterView,
  resolveTaskCenterStateGroup
} from './task-center-view-model.js'
import { resolveSourcePlatformLabel } from '@shared/sources/source-platform-registry.js'

const DEFAULT_SUMMARY = Object.freeze({
  total: 0,
  activeCount: 0,
  attentionCount: 0,
  failedCount: 0,
  historyCount: 0,
  badgeCount: 0,
  byState: {}
})

const SIDEBAR_GAME_LIMIT = 4
const GAME_INDEX_PAGE_SIZE = 100
const SORT_VALUES = new Set(['priority', 'updated', 'name'])

export function useTaskCenterQuery({ route, t, installStore, publishAiPageContext }) {
  const loading = ref(false)
  const refreshing = ref(false)
  const hasLoaded = ref(false)
  const loadError = ref('')
  const operationFeedback = ref('')

  const sourceSummary = ref({ ...DEFAULT_SUMMARY })
  const sourceRecords = ref([])
  const sourceTotal = ref(0)
  const gameIndexRecords = ref([])

  const activeView = ref(normalizeTaskCenterView(route.query.view))
  const gameFilter = ref(String(route.query.game || ''))
  const sourceFilter = ref('')
  const searchText = ref('')
  const sortMode = ref('priority')
  const gamesExpanded = ref(false)
  const page = ref(1)
  const pageSize = 100
  const selectedTask = ref(null)
  const selectedDetail = ref({})
  const detailOpen = ref(false)
  const detailLoading = ref(false)
  const selectedJobIds = ref(new Set())
  const operatingTaskIds = ref(new Set())

  let listRequestSerial = 0
  let detailRequestSerial = 0
  let summaryRefreshTimer = null
  let autoRefreshTimer = null
  let active = false
  let gameIndexRequestSerial = 0
  let navigationSerial = 0

  const legacyTasks = computed(() => installStore.waitingInstallList || [])
  const summary = computed(() => mergeInstallTaskSummary(sourceSummary.value, legacyTasks.value))

  const gameIndex = computed(() => {
    const games = new Map()
    for (const record of gameIndexRecords.value) {
      const task = adaptSourceInstallTask(record)
      if (!task.gameKey) continue
      const entry = games.get(task.gameKey) || {
        key: task.gameKey,
        name: task.gameName,
        root: task.gameRoot,
        count: 0
      }
      entry.count += 1
      if (!entry.name && task.gameName) entry.name = task.gameName
      if (!entry.root && task.gameRoot) entry.root = task.gameRoot
      games.set(task.gameKey, entry)
    }
    return [...games.values()].sort((left, right) => right.count - left.count)
  })
  const visibleGames = computed(() =>
    gamesExpanded.value ? gameIndex.value : gameIndex.value.slice(0, SIDEBAR_GAME_LIMIT)
  )
  const hiddenGameCount = computed(() => Math.max(0, gameIndex.value.length - SIDEBAR_GAME_LIMIT))
  const sourceOptions = computed(() => {
    const sources = new Map()
    for (const record of gameIndexRecords.value) {
      const task = adaptSourceInstallTask(record)
      if (task.source?.key) sources.set(task.source.key, task.source.label || task.source.key)
    }
    if (sourceFilter.value && !sources.has(sourceFilter.value)) {
      sources.set(
        sourceFilter.value,
        resolveSourcePlatformLabel(sourceFilter.value, sourceFilter.value)
      )
    }
    return [...sources.entries()].map(([value, label]) => ({ value, label }))
  })

  const visibleLegacyTasks = computed(() => {
    if (gameFilter.value) return []
    if (!sourceFilter.value) return legacyTasks.value
    return legacyTasks.value.filter(
      (task) => String(task?.sourceType || '').toLowerCase() === sourceFilter.value.toLowerCase()
    )
  })
  const baseTasks = computed(() =>
    buildTaskCenterViewModels(sourceRecords.value, visibleLegacyTasks.value, activeView.value)
  )
  const tasks = computed(() => {
    const keyword = searchText.value.trim().toLowerCase()
    const filtered = keyword
      ? baseTasks.value.filter((task) =>
          [task.title, task.gameName, task.source?.label, task.source?.key]
            .filter(Boolean)
            .some((value) => String(value).toLowerCase().includes(keyword))
        )
      : baseTasks.value
    if (sortMode.value === 'updated') {
      return [...filtered].sort(
        (left, right) => new Date(right.updatedAt || 0) - new Date(left.updatedAt || 0)
      )
    }
    if (sortMode.value === 'name') {
      return [...filtered].sort((left, right) =>
        String(left.title).localeCompare(String(right.title))
      )
    }
    return filtered
  })
  const hasListFilters = computed(() => Boolean(searchText.value.trim() || sourceFilter.value))
  const listCount = computed(() => {
    if (searchText.value.trim()) return tasks.value.length
    if (gameFilter.value || sourceFilter.value) {
      return sourceTotal.value + baseTasks.value.filter((task) => task.kind === 'legacy').length
    }
    return getTaskCenterViewCount(summary.value, activeView.value)
  })
  const emptyTitle = computed(() => t(`taskCenter.empty.${activeView.value}`))
  const emptyText = computed(() =>
    activeView.value === 'all' && !gameFilter.value
      ? t('taskCenter.empty.allHint')
      : t('taskCenter.table.newTasks')
  )

  const totalPages = computed(() => Math.max(1, Math.ceil(sourceTotal.value / pageSize)))

  const selectedTaskId = computed(() => (detailOpen.value ? selectedTask.value?.id || '' : ''))
  const drawerLabel = computed(() =>
    t('taskCenter.detail.label', { title: selectedTask.value?.title || '' })
  )

  async function refreshSelectedTaskDetail(options = {}) {
    const task = selectedTask.value
    if (!active || !detailOpen.value || task?.kind !== 'source' || !task.id) return false

    const selectedId = String(task.id)
    const requestSerial = ++detailRequestSerial
    try {
      const result = await invokeSafe('source-install-task:detail', { jobId: selectedId })
      if (
        requestSerial !== detailRequestSerial ||
        !detailOpen.value ||
        String(selectedTask.value?.id || '') !== selectedId
      ) {
        return false
      }
      if (result?.success === false || !result?.data) {
        throw new Error(result?.message || '')
      }

      const nextTask = adaptSourceInstallTask(result.data.job || result.data)
      if (nextTask?.id) selectedTask.value = nextTask
      selectedDetail.value = result.data
      return true
    } catch (error) {
      if (requestSerial === detailRequestSerial && options.reportError) {
        operationFeedback.value = t('taskCenter.detail.loadFailed', {
          reason: describeTaskError(error)
        })
        $message.error(operationFeedback.value)
      }
      return false
    } finally {
      if (
        requestSerial === detailRequestSerial &&
        String(selectedTask.value?.id || '') === selectedId
      ) {
        detailLoading.value = false
      }
    }
  }

  async function loadTasks(options = {}) {
    if (!active) return
    const requestSerial = ++listRequestSerial
    const manual = options.manual === true
    if (manual || hasLoaded.value) refreshing.value = true
    else loading.value = true
    loadError.value = ''

    try {
      const [nextSummary, listResult] = await Promise.all([
        invokeSafe('source-install-task:summary', {}),
        invokeSafe('source-install-task:list', {
          stateGroup: resolveTaskCenterStateGroup(activeView.value),
          gameKey: gameFilter.value,
          source: sourceFilter.value,
          page: page.value,
          pageSize
        }),
        options.withIndex ? loadGameIndex() : null
      ])
      if (requestSerial !== listRequestSerial) return
      sourceSummary.value = { ...DEFAULT_SUMMARY, ...(nextSummary || {}) }
      sourceRecords.value = Array.isArray(listResult?.records) ? listResult.records : []
      sourceTotal.value = Number(listResult?.total || 0)
      if (detailOpen.value && selectedTask.value?.kind === 'source') {
        const updatedTask = tasks.value.find(
          (task) =>
            task.kind === 'source' && String(task.id) === String(selectedTask.value?.id || '')
        )
        if (updatedTask) selectedTask.value = updatedTask
        await refreshSelectedTaskDetail()
        if (requestSerial !== listRequestSerial) return
      }
      pruneSelection()
      hasLoaded.value = true
      publishAiPageContext()
    } catch (error) {
      if (requestSerial !== listRequestSerial) return
      loadError.value = describeTaskError(error)
    } finally {
      if (requestSerial === listRequestSerial) {
        loading.value = false
        refreshing.value = false
      }
    }
  }

  async function openTask(task = {}) {
    if (!active || !task?.id) return
    const navigation = ++navigationSerial
    ++detailRequestSerial
    selectedTask.value = task
    selectedDetail.value = {}
    detailOpen.value = true
    operationFeedback.value = ''

    if (task.kind === 'legacy') {
      selectedDetail.value = task.raw || {}
      detailLoading.value = false
    } else {
      detailLoading.value = true
      await refreshSelectedTaskDetail({ reportError: true })
    }

    if (navigation === navigationSerial) publishAiPageContext()
  }

  function closeDetail() {
    ++navigationSerial
    ++detailRequestSerial
    detailLoading.value = false
    detailOpen.value = false
    selectedTask.value = null
    selectedDetail.value = {}
    if (active) publishAiPageContext()
  }

  async function loadGameIndex() {
    const request = ++gameIndexRequestSerial
    try {
      const result = await invokeSafe('source-install-task:list', {
        page: 1,
        pageSize: GAME_INDEX_PAGE_SIZE
      })
      if (request !== gameIndexRequestSerial) return
      gameIndexRecords.value = Array.isArray(result?.records) ? result.records : []
    } catch {
      // 只影响侧栏「按游戏」和来源下拉，列表本身照常显示。
    }
  }

  function pruneSelection() {
    if (!selectedJobIds.value.size) return
    const visible = new Set(
      tasks.value.filter((task) => task.kind === 'source').map((task) => String(task.id))
    )
    const next = new Set([...selectedJobIds.value].filter((id) => visible.has(id)))
    if (next.size !== selectedJobIds.value.size) selectedJobIds.value = next
  }

  function clearListFilters() {
    searchText.value = ''
    sourceFilter.value = ''
  }

  async function restoreRouteSelection() {
    if (!active) return
    const jobId = String(route.query.jobId || route.query.job_id || '').trim()
    const legacyId = String(route.query.legacyTaskId || route.query.legacy_task_id || '').trim()
    const navigation = ++navigationSerial
    if (!jobId && !legacyId) return
    const kind = jobId ? 'source' : 'legacy'
    const id = jobId || legacyId
    if (
      detailOpen.value &&
      selectedTask.value?.kind === kind &&
      String(selectedTask.value.id) === id
    )
      return
    const local = tasks.value.find((task) => task.kind === kind && String(task.id) === id)
    if (local) return openTask(local)
    if (!jobId) return

    try {
      const result = await invokeSafe('source-install-task:detail', { jobId })
      if (
        navigation !== navigationSerial ||
        String(route.query.jobId || route.query.job_id || '').trim() !== jobId ||
        result?.success === false ||
        !result?.data
      )
        return
      const task = adaptSourceInstallTask(result.data.job || result.data)
      if (!task?.id) return
      ++detailRequestSerial
      selectedTask.value = task
      selectedDetail.value = result.data
      detailLoading.value = false
      detailOpen.value = true
      operationFeedback.value = ''
      publishAiPageContext()
    } catch (error) {
      if (navigation === navigationSerial) {
        operationFeedback.value = t('taskCenter.detail.loadFailed', {
          reason: describeTaskError(error)
        })
        $message.error(operationFeedback.value)
      }
    }
  }

  function scheduleRefresh() {
    if (!active || summaryRefreshTimer !== null) return
    summaryRefreshTimer = window.setTimeout(() => {
      summaryRefreshTimer = null
      if (operatingTaskIds.value.size > 0) {
        scheduleRefresh()
        return
      }
      loadTasks({ withIndex: true })
    }, 250)
  }

  function previousPage() {
    if (page.value <= 1) return
    page.value -= 1
  }

  function nextPage() {
    if (page.value >= totalPages.value) return
    page.value += 1
  }

  useIpc('source-install-task:updated', scheduleRefresh)

  useIpc('getTaskCenterGameListDataSuccess', (data = []) => setTaskCenterLibraryGames(data))
  useIpc('source-install-task:item-updated', scheduleRefresh)
  useIpc('source-install-task:artifact-updated', scheduleRefresh)

  watch([activeView, gameFilter, sourceFilter], async () => {
    if (page.value !== 1) {
      page.value = 1
      return
    }
    selectedJobIds.value = new Set()
    closeDetail()
    await loadTasks()
  })

  watch(page, async () => {
    selectedJobIds.value = new Set()
    closeDetail()
    await loadTasks()
  })

  watch(searchText, () => {
    pruneSelection()
    if (active) publishAiPageContext()
  })

  watch(sortMode, (value) => {
    if (!SORT_VALUES.has(value)) sortMode.value = 'priority'
  })

  watch(
    () => summary.value,
    () => active && publishAiPageContext(),
    { deep: true }
  )

  function requestLibraryGames() {
    try {
      ipcRenderer.send('getTaskCenterGameListData')
    } catch {
      // 通道不可用时只是没有封面，不影响任务列表。
    }
  }

  function refreshAll() {
    requestLibraryGames()
    return loadTasks({ manual: true, withIndex: true })
  }

  async function start() {
    if (active) return
    active = true
    const navigation = navigationSerial
    installStore.cleanupInstallTasks()
    requestLibraryGames()
    autoRefreshTimer = window.setInterval(() => {
      if (!document.hidden && !loading.value && !refreshing.value && !operatingTaskIds.value.size) {
        void loadTasks()
      }
    }, 2500)
    await loadTasks({ withIndex: true })
    if (active && navigation === navigationSerial) await restoreRouteSelection()
  }

  function stop() {
    active = false
    ++navigationSerial
    ++listRequestSerial
    ++detailRequestSerial
    ++gameIndexRequestSerial
    window.clearTimeout(summaryRefreshTimer)
    window.clearInterval(autoRefreshTimer)
    summaryRefreshTimer = null
    autoRefreshTimer = null
    loading.value = false
    refreshing.value = false
    detailLoading.value = false
  }

  onMounted(start)
  onActivated(start)
  onDeactivated(stop)
  onBeforeUnmount(stop)

  return {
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
    operationFeedback,
    selectedJobIds,
    operatingTaskIds,
    loadTasks,
    restoreRouteSelection
  }
}
