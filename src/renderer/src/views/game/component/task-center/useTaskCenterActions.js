import { invokeSafe } from '@renderer/common/ipcRenderer.js'
import { computed, ref } from 'vue'
import { $message } from '@renderer/common/message.js'
import { useAiAssistantStore } from '@renderer/store/aiAssistantStore.js'
import {
  buildInstallFailureRecoveryPrompt,
  canDiagnoseSourceInstallTask
} from '@shared/installation/install-failure-recovery.js'
import { openNexusAuthorizationPanel } from '@renderer/store/nexusAuthorizationPanel.js'
import { requestWorkshopComponent } from '@renderer/store/workshopComponent.js'
import { WORKSHOP_COMPONENT_REQUIRED } from '@shared/i18n/workshop-component-messages.js'
import { describeTaskError } from './task-center-view-model.js'

const BULK_ACTIONS = Object.freeze(['pause', 'resume', 'retry', 'cancel', 'delete'])

export function useTaskCenterActions(
  query,
  { t, installStore, selectDownloads, publishAiPageContext }
) {
  const {
    operationFeedback,
    activeView,
    gameFilter,
    selectedTask,
    selectedDetail,
    selectedJobIds,
    operatingTaskIds,
    summary,
    tasks,
    loadTasks,
    openTask,
    closeDetail
  } = query
  const aiAssistantStore = useAiAssistantStore()

  const copyingDiagnostics = ref(false)

  const confirmOpen = ref(false)
  const confirmIntent = ref(null)

  const canClearHistory = computed(
    () =>
      ['completed', 'cancelled'].includes(activeView.value) &&
      !gameFilter.value &&
      Number(summary.value.historyCount || 0) > 0 &&
      selectedJobIds.value.size === 0
  )

  const selectedIds = computed(() => [...selectedJobIds.value])
  const operatingIds = computed(() => [...operatingTaskIds.value])
  const selectedCount = computed(() => selectedJobIds.value.size)
  const selectedTasks = computed(() =>
    tasks.value.filter(
      (task) => task.kind === 'source' && selectedJobIds.value.has(String(task.id))
    )
  )
  const bulkActions = computed(() =>
    BULK_ACTIONS.map((action) => ({
      action,
      count: selectedTasks.value.filter((task) => task.actions?.includes(action)).length
    }))
  )

  const selectedOperating = computed(() =>
    selectedTask.value ? operatingTaskIds.value.has(String(selectedTask.value.id)) : false
  )

  const toolbarOperationLoading = computed(
    () =>
      operatingTaskIds.value.has('bulk') ||
      operatingTaskIds.value.has('bulk-delete') ||
      operatingTaskIds.value.has('clear-history')
  )

  const confirmTitle = computed(() => {
    const intent = confirmIntent.value
    if (intent?.type === 'bulk-delete') return t('taskCenter.confirm.bulkDeleteTitle')
    if (intent?.type === 'bulk-cancel') return t('taskCenter.confirm.bulkCancelTitle')
    if (intent?.type === 'clear-history') return t('taskCenter.confirm.clearHistoryTitle')
    if (intent?.action === 'cancel') return t('taskCenter.confirm.cancelTitle')
    if (intent?.action === 'remove') return t('taskCenter.confirm.removeTitle')
    return t('taskCenter.confirm.deleteTitle')
  })

  const confirmDescription = computed(() => {
    const intent = confirmIntent.value
    if (intent?.type === 'bulk-delete') {
      return t('taskCenter.confirm.bulkDeleteText', { count: intent.tasks?.length || 0 })
    }
    if (intent?.type === 'bulk-cancel') {
      return t('taskCenter.confirm.bulkCancelText', { count: intent.tasks?.length || 0 })
    }
    if (intent?.type === 'clear-history') {
      return t('taskCenter.confirm.clearHistoryText', {
        count: Number(summary.value.historyCount || 0)
      })
    }
    if (intent?.action === 'cancel') return t('taskCenter.confirm.cancelText')
    if (intent?.action === 'remove') {
      const task = intent?.task
      if (task?.kind === 'legacy') return t('taskCenter.confirm.removeLegacyText')
      if (!task?.actions?.includes('delete') && task?.actions?.includes('cancel')) {
        return t('taskCenter.confirm.removeRunningText')
      }
    }
    return t('taskCenter.confirm.deleteText')
  })

  const confirmText = computed(() => {
    const intent = confirmIntent.value
    if (intent?.action === 'cancel' || intent?.type === 'bulk-cancel') {
      return t('taskCenter.confirm.confirmCancel')
    }
    if (intent?.type === 'clear-history') return t('taskCenter.confirm.confirmClear')
    if (intent?.action === 'remove') return t('taskCenter.confirm.confirmRemove')
    return t('taskCenter.confirm.confirmDelete')
  })

  function setOperation(taskId, active) {
    const next = new Set(operatingTaskIds.value)
    if (active) next.add(String(taskId))
    else next.delete(String(taskId))
    operatingTaskIds.value = next
  }

  function openLegacyTask(task = {}) {
    window.dispatchEvent(
      new CustomEvent('vertex:open-install-task-detail', {
        detail: { taskId: String(task?.id || task?.raw?.taskId || '') }
      })
    )
  }

  async function copyDiagnostics(task = selectedTask.value) {
    if (copyingDiagnostics.value) return
    copyingDiagnostics.value = true
    try {
      const result =
        task?.kind === 'source'
          ? await invokeSafe('source-install-task:detail', {
              jobId: String(task.id),
              format: 'diagnostic-json'
            })
          : null
      if (
        task?.kind === 'source' &&
        (result?.success !== true || typeof result?.data !== 'string')
      ) {
        throw new Error(result?.message || t('taskCenter.feedback.diagnosticsFailed'))
      }
      const content = result
        ? result.data
        : JSON.stringify(
            {
              task: selectedDetail.value?.job || task?.raw || {},
              precheck: selectedDetail.value?.precheck || {},
              failure: selectedDetail.value?.failure || {},
              health: selectedDetail.value?.health || {},
              items: selectedDetail.value?.items || [],
              artifacts: selectedDetail.value?.artifacts || [],
              logs: selectedDetail.value?.logs || []
            },
            null,
            2
          )
      await navigator.clipboard.writeText(content)
      operationFeedback.value = t('taskCenter.feedback.copied')
      $message.success(operationFeedback.value)
    } catch (error) {
      operationFeedback.value = t('taskCenter.feedback.copyFailed', {
        reason: describeTaskError(error)
      })
      $message.error(operationFeedback.value)
    } finally {
      copyingDiagnostics.value = false
    }
  }

  function requestDangerAction(action, task = selectedTask.value) {
    confirmIntent.value = { type: 'single', action, task }
    confirmOpen.value = true
  }

  function requestClearHistory() {
    confirmIntent.value = { type: 'clear-history' }
    confirmOpen.value = true
  }

  async function invokeSourceAction(action, task, options = {}) {
    if (action === 'retry' && task.failureStage === WORKSHOP_COMPONENT_REQUIRED) {
      const prepare = options.prepareWorkshop || requestWorkshopComponent
      if (!(await prepare())) return null
    }
    const channelMap = {
      pause: 'source-install-task:pause',
      resume: 'source-install-task:resume',
      cancel: 'source-install-task:cancel',
      retry: 'source-install-task:retry',
      delete: 'source-install-task:delete'
    }
    const channel = channelMap[action]
    if (!channel) throw new Error(t('taskCenter.feedback.failed'))
    const payload =
      action === 'delete'
        ? { jobIds: [task.id], expectedStates: { [task.id]: task.state } }
        : {
            jobId: task.id,
            expectedState: task.state,
            ...(action === 'retry' && options.componentSelections
              ? { componentSelections: options.componentSelections }
              : {})
          }
    const result = await invokeSafe(channel, payload)
    if (result?.success === false) {
      const error = new Error(result.message || '')
      error.code = result.code || result.reasonCode || 'task_action_not_allowed'
      throw error
    }
    return result
  }

  async function executeSourceAction(action, task = selectedTask.value, options = {}) {
    if (!task?.id || operatingTaskIds.value.has(String(task.id))) return
    setOperation(task.id, true)
    operationFeedback.value = ''
    try {
      const result = await invokeSourceAction(action, task, options)
      if (!result) return
      operationFeedback.value = result?.message || t('taskCenter.feedback.done')
      $message.success(operationFeedback.value)
      if (action === 'delete') closeDetail()
      await loadTasks({ manual: true })
    } catch (error) {
      operationFeedback.value = describeTaskError(error)
      $message.error(operationFeedback.value)
      return { success: false, message: operationFeedback.value }
    } finally {
      setOperation(task.id, false)
    }
  }

  async function removeTask(task = selectedTask.value) {
    if (!task?.id || operatingTaskIds.value.has(String(task.id))) return
    setOperation(task.id, true)
    operationFeedback.value = ''

    try {
      if (task.kind === 'legacy') {
        if (!task.actions?.includes('legacy_delete')) {
          throw Object.assign(new Error(t('taskCenter.feedback.legacyBusy')), {
            code: 'task_operation_in_progress'
          })
        }
        installStore.removeTask(task.id)
        operationFeedback.value = t('taskCenter.feedback.legacyRemoved')
        $message.success(operationFeedback.value)
        if (String(selectedTask.value?.id || '') === String(task.id)) closeDetail()
        publishAiPageContext()
        return
      }

      let expectedState = task.state
      if (!task.actions?.includes('delete') && task.actions?.includes('cancel')) {
        const cancelResult = await invokeSafe('source-install-task:cancel', {
          jobId: task.id,
          expectedState: task.state,
          awaitStopped: true
        })
        if (cancelResult?.success === false) {
          const error = new Error(cancelResult.message || '')
          error.code = cancelResult.code || cancelResult.reasonCode || 'task_action_not_allowed'
          throw error
        }
        expectedState = 'cancelled'
      }

      const result = await invokeSafe('source-install-task:delete', {
        jobIds: [task.id],
        expectedStates: { [task.id]: expectedState }
      })
      if (result?.success === false) {
        const error = new Error(result.message || '')
        error.code = result.code || result.reasonCode || 'task_delete_not_terminal'
        throw error
      }
      operationFeedback.value = result?.message || t('taskCenter.feedback.deleted', { count: 1 })
      $message.success(operationFeedback.value)
      const nextSelectedIds = new Set(selectedJobIds.value)
      nextSelectedIds.delete(String(task.id))
      selectedJobIds.value = nextSelectedIds
      if (String(selectedTask.value?.id || '') === String(task.id)) closeDetail()
      await loadTasks({ manual: true })
    } catch (error) {
      operationFeedback.value = describeTaskError(error)
      $message.error(operationFeedback.value)
      if (task.kind === 'source') await loadTasks({ manual: true })
      return { success: false, message: operationFeedback.value }
    } finally {
      setOperation(task.id, false)
    }
  }

  function bulkTargets(action) {
    return selectedTasks.value.filter((task) => task.actions?.includes(action))
  }

  function requestBulkAction(action) {
    const targets = bulkTargets(action)
    if (!targets.length) return
    if (action === 'delete') {
      confirmIntent.value = { type: 'bulk-delete', tasks: targets }
      confirmOpen.value = true
      return
    }
    if (action === 'cancel') {
      confirmIntent.value = { type: 'bulk-cancel', tasks: targets }
      confirmOpen.value = true
      return
    }
    return runBulkAction(action, targets)
  }

  function reportBulkResult(done, failures = [], skipped = 0) {
    if (failures.length) {
      operationFeedback.value = t('taskCenter.feedback.bulkPartial', {
        done,
        failed: failures.length,
        reason: describeTaskError(failures[0])
      })
      $message.error(operationFeedback.value)
    } else {
      operationFeedback.value = t('taskCenter.feedback.bulkDone', { count: done })
      $message.success(operationFeedback.value)
    }
    if (skipped > 0) $message.warning(t('taskCenter.feedback.bulkSkipped', { count: skipped }))
  }

  async function runBulkAction(action, targets = bulkTargets(action)) {
    if (!targets.length || operatingTaskIds.value.has('bulk')) return
    let skipped = selectedTasks.value.length - targets.length
    setOperation('bulk', true)
    let done = 0
    const failures = []
    let workshopPreparation
    const prepareWorkshop = () => (workshopPreparation ||= requestWorkshopComponent())
    try {
      for (const task of targets) {
        try {
          const result = await invokeSourceAction(action, task, { prepareWorkshop })
          if (result) done += 1
          else skipped += 1
        } catch (error) {
          failures.push(error)
        }
      }
      reportBulkResult(done, failures, skipped)
      if (action === 'cancel') selectedJobIds.value = new Set()
      await loadTasks({ manual: true })
    } finally {
      setOperation('bulk', false)
    }
    return failures.length && !done
      ? { success: false, message: operationFeedback.value }
      : undefined
  }

  async function deleteSelectedTasks(targets = bulkTargets('delete')) {
    if (!targets.length) return
    const lockId = 'bulk-delete'
    setOperation(lockId, true)
    try {
      const result = await invokeSafe('source-install-task:delete', {
        jobIds: targets.map((task) => task.id),
        expectedStates: Object.fromEntries(targets.map((task) => [task.id, task.state]))
      })
      if (result?.success === false) {
        const error = new Error(result.message || '')
        error.code = result.code || result.reasonCode || 'task_delete_not_terminal'
        throw error
      }
      operationFeedback.value = t('taskCenter.feedback.deleted', {
        count: Number(result?.deletedCount || 0)
      })
      $message.success(operationFeedback.value)
      selectedJobIds.value = new Set()
      if (targets.some((task) => String(task.id) === String(selectedTask.value?.id))) closeDetail()
      await loadTasks({ manual: true, withIndex: true })
    } catch (error) {
      operationFeedback.value = describeTaskError(error)
      $message.error(operationFeedback.value)
      return { success: false, message: operationFeedback.value }
    } finally {
      setOperation(lockId, false)
    }
  }

  async function clearHistory() {
    const lockId = 'clear-history'
    setOperation(lockId, true)
    try {
      const result = await invokeSafe('source-install-task:clear-completed', {})
      if (result?.success === false) {
        const error = new Error(result.message || '')
        error.code = result.code || result.reasonCode || 'task_state_changed'
        throw error
      }
      operationFeedback.value = t('taskCenter.feedback.cleared', {
        count: Number(result?.clearedCount || 0)
      })
      $message.success(operationFeedback.value)
      selectedJobIds.value = new Set()
      closeDetail()
      await loadTasks({ manual: true, withIndex: true })
    } catch (error) {
      operationFeedback.value = describeTaskError(error)
      $message.error(operationFeedback.value)
      return { success: false, message: operationFeedback.value }
    } finally {
      setOperation(lockId, false)
    }
  }

  async function confirmDangerAction() {
    const intent = confirmIntent.value
    if (!intent) return { success: false, message: t('taskCenter.feedback.failed') }
    if (intent.type === 'bulk-delete') return deleteSelectedTasks(intent.tasks)
    if (intent.type === 'bulk-cancel') return runBulkAction('cancel', intent.tasks)
    if (intent.type === 'clear-history') return clearHistory()
    if (intent.action === 'remove') return removeTask(intent.task)
    return executeSourceAction(intent.action, intent.task)
  }

  function handleTaskAction(action, task, options = {}) {
    if (action === 'diagnose') return diagnoseFailedTask(task)
    if (action === 'legacy_open') return openLegacyTask(task)
    if (['handle', 'select'].includes(action)) return openTask(task)
    // 校验失败时「重新校验」就是重试：已装好的任务项会复用，只重新跑校验。
    if (action === 'recheck') return executeSourceAction('retry', task, options)
    if (action === 'authorize') {
      const authorizationItems = Array.isArray(selectedDetail.value?.nexusAuthorization?.items)
        ? selectedDetail.value.nexusAuthorization.items
        : []
      openNexusAuthorizationPanel(
        String(task?.id || ''),
        authorizationItems.find((item) =>
          ['waiting_authorization', 'authenticating'].includes(item.status)
        )?.itemId || ''
      )
      return
    }
    if (action === 'view_download') return selectDownloads('downloading')
    if (action === 'copy_diagnostics') return copyDiagnostics(task)
    if (['cancel', 'delete', 'remove'].includes(action)) return requestDangerAction(action, task)
    return executeSourceAction(action, task, options)
  }

  async function diagnoseFailedTask(task) {
    if (!canDiagnoseSourceInstallTask(task) || operatingTaskIds.value.has(task.id)) return
    if (aiAssistantStore.isProcessing) {
      $message.warning(t('taskCenter.feedback.aiBusy'))
      return
    }
    operatingTaskIds.value = new Set([...operatingTaskIds.value, task.id])
    try {
      publishAiPageContext()
      await invokeSafe('ai-assistant-window:open', { source: 'failed-install-task' }, {})
      const diagnosis = await invokeSafe('mcp:manage', {
        action: 'recoveryEvidence',
        jobId: task.id
      })
      if (!diagnosis?.success)
        throw new Error(t('mcp.errors.' + (diagnosis?.errorCode || 'diagnosis_unavailable')))
      const result = await aiAssistantStore.sendMessage(
        buildInstallFailureRecoveryPrompt(task, diagnosis.evidence, t),
        {
          diagnosisJobId: task.id
        }
      )
      if (result?.accepted === false) $message.warning(t('taskCenter.feedback.aiNotStarted'))
    } catch (error) {
      $message.error(error?.message || t('taskCenter.feedback.aiOpenFailed'))
    } finally {
      const pending = new Set(operatingTaskIds.value)
      pending.delete(task.id)
      operatingTaskIds.value = pending
    }
  }

  function toggleSelection(task = {}, checked = false) {
    if (task.kind !== 'source' || !task.id) return
    const next = new Set(selectedJobIds.value)
    if (checked) next.add(String(task.id))
    else next.delete(String(task.id))
    selectedJobIds.value = next
    publishAiPageContext()
  }

  function toggleAllSelection(checked = false) {
    const ids = tasks.value.filter((task) => task.kind === 'source').map((task) => String(task.id))
    const next = new Set(selectedJobIds.value)
    ids.forEach((id) => (checked ? next.add(id) : next.delete(id)))
    selectedJobIds.value = next
    publishAiPageContext()
  }

  function clearSelection() {
    selectedJobIds.value = new Set()
    publishAiPageContext()
  }

  return {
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
  }
}
