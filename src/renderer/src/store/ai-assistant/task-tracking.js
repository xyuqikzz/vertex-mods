import { invokeSafe } from '@renderer/common/ipcRenderer.js'
import { uiMessage } from '@renderer/i18n/message.js'
import { computed, ref, onScopeDispose } from 'vue'
import router from '@renderer/router/index.js'
import { $message } from '@renderer/common/message.js'
import { sanitizeIpcPayload } from '@renderer/utils/ipc-payload.js'
import {
  canAnalyzeTaskLogs,
  createTaskLogAnalysisPrompt,
  filterInstallRelatedAgentTasks,
  resolveTaskCompletionSummary,
  resolveTaskErrorMessage,
  resolveTaskFailureSummary,
  resolveTaskId,
  resolveTaskLinkedJobId
} from '@renderer/component/ai-assistant/agentTaskPanelView.js'
import { uiText, createId, createMessage } from './messages.js'
import { objectOrEmpty as getObjectField } from '@shared/utils/values.js'

function resolveInstallTaskJobId(target = {}) {
  if (!target || typeof target !== 'object') return ''
  return (
    resolveTaskLinkedJobId(target) ||
    String(
      target.linkedJobId ||
        target.linked_job_id ||
        target.sourceInstallTaskId ||
        target.source_install_task_id ||
        target.jobId ||
        target.job_id ||
        target?.result?.jobId ||
        target?.result?.job_id ||
        target?.sourceInstallJob?.jobId ||
        target?.sourceInstallJob?.job_id ||
        ''
    ).trim()
  )
}

const AGENT_TASK_FEEDBACK_STAGES = new Set(['completed', 'failed', 'cancelled', 'rolled_back'])

export function useAssistantTasks(
  session,
  {
    effectiveSelectedMode,
    isProcessing,
    persistCurrentSession,
    appendOperationMessage,
    refreshInstallTaskSnapshot,
    sendMessage,
    syncPendingResultCount
  }
) {
  const { currentSessionId, deletedSessionIds, messages, candidates, installPlan } = session

  const agentTasks = ref([])

  const agentTaskLoading = ref(false)

  const agentTaskActionBusyTaskId = ref('')

  let agentTaskRefreshTimer = null

  let agentTaskRequestSerial = 0

  let agentTaskTerminalFeedbackKeys = new Set()

  const agentTaskSummary = computed(() => {
    const tasks = filterInstallRelatedAgentTasks(agentTasks.value)
    return {
      total: tasks.length,
      active: tasks.filter((task) =>
        [
          'queued',
          'analyzing',
          'searching',
          'resolving_dependencies',
          'downloading',
          'inspecting',
          'planning',
          'installing',
          'verifying'
        ].includes(String(task?.stage || '').trim())
      ).length,
      failed: tasks.filter((task) => String(task?.stage || '').trim() === 'failed').length
    }
  })

  function rebuildAgentTaskTerminalFeedbackKeys() {
    agentTaskTerminalFeedbackKeys = new Set(
      messages.value
        .map((message) => String(message?.agentTaskFeedback?.key || '').trim())
        .filter(Boolean)
    )
  }

  function normalizeAgentTaskList(result = []) {
    const payload = sanitizeIpcPayload(result, [])
    if (Array.isArray(payload)) return payload
    if (Array.isArray(payload?.records)) return payload.records
    if (Array.isArray(payload?.tasks)) return payload.tasks
    return []
  }

  function resolveAgentTaskSourceJob(task = {}) {
    return sanitizeIpcPayload(task?.result?.sourceInstallJob || task?.sourceInstallJob || {}, {})
  }

  function buildAgentTaskTerminalFeedback(task = {}) {
    const stage = String(task?.stage || '').trim()
    const sourceJob = resolveAgentTaskSourceJob(task)
    const title = String(
      sourceJob.title || task.currentTarget || uiText('assistantStatus.installTask')
    ).trim()
    const completionSummary = resolveTaskCompletionSummary(task)
    const failureSummary = resolveTaskFailureSummary(task)
    const errorMessage = resolveTaskErrorMessage(task)

    if (stage === 'completed') {
      return {
        type: 'success',
        content: [
          title
            ? uiText('ui.valueCompleted', { value1: title })
            : uiText('assistantStatus.completed'),
          completionSummary
        ]
          .filter(Boolean)
          .join('\n')
      }
    }
    if (stage === 'failed') {
      return {
        type: 'error',
        content: [
          title
            ? uiText('ui.valueFailedVariant2', { value1: title })
            : uiText('assistantStatus.failed'),
          failureSummary || errorMessage
        ]
          .filter(Boolean)
          .join('\n')
      }
    }
    if (stage === 'cancelled') {
      return {
        type: 'warning',
        content: title
          ? uiText('ui.valueCancelled', { value1: title })
          : uiText('assistantStatus.cancelled')
      }
    }
    if (stage === 'rolled_back') {
      return {
        type: 'success',
        content: [
          title
            ? uiText('ui.valueRolledBack', { value1: title })
            : uiText('assistantStatus.rolledBack'),
          completionSummary
        ]
          .filter(Boolean)
          .join('\n')
      }
    }
    return null
  }

  function hasAgentTaskTerminalFeedback(feedbackKey = '') {
    if (!feedbackKey) return true
    return messages.value.some(
      (message) => String(message?.agentTaskFeedback?.key || '').trim() === feedbackKey
    )
  }

  function appendAgentTaskTerminalFeedback(task = {}) {
    const taskId = resolveTaskId(task)
    const linkedJobId = resolveTaskLinkedJobId(task)
    const stage = String(task?.stage || '').trim()
    if (!taskId || !linkedJobId || !AGENT_TASK_FEEDBACK_STAGES.has(stage)) {
      return false
    }

    const feedbackKey = `${taskId}:${linkedJobId}:${stage}`
    if (
      agentTaskTerminalFeedbackKeys.has(feedbackKey) ||
      hasAgentTaskTerminalFeedback(feedbackKey)
    ) {
      agentTaskTerminalFeedbackKeys.add(feedbackKey)
      return false
    }

    const feedback = buildAgentTaskTerminalFeedback(task)
    if (!feedback?.content) {
      return false
    }

    agentTaskTerminalFeedbackKeys.add(feedbackKey)
    messages.value.push(
      createMessage('assistant', feedback.content, {
        type: feedback.type,
        agentTaskFeedback: {
          key: feedbackKey,
          taskId,
          linkedJobId,
          stage
        }
      })
    )
    syncPendingResultCount()
    persistCurrentSession()
    return true
  }

  async function refreshAgentTasks(options = {}) {
    const requestSerial = ++agentTaskRequestSerial
    if (options?.silent !== true) {
      agentTaskLoading.value = true
    }
    try {
      const result = await invokeSafe(
        'agent-task:list',
        {
          sessionId: currentSessionId.value,
          limit: 10
        },
        {}
      )
      if (requestSerial !== agentTaskRequestSerial) return false
      agentTasks.value = normalizeAgentTaskList(result)
      return true
    } catch {
      if (requestSerial !== agentTaskRequestSerial) return false
      agentTasks.value = []
      return false
    } finally {
      if (requestSerial === agentTaskRequestSerial) {
        agentTaskLoading.value = false
      }
    }
  }

  async function openInstallTaskDetail(target = {}) {
    const safeTarget = sanitizeIpcPayload(target, {})
    const jobId = resolveInstallTaskJobId(safeTarget)
    if (!jobId) {
      $message.warning(uiMessage('ui.noInstallationTaskIsAvailableToOpen'))
      messages.value.push(
        createMessage('assistant', uiMessage('assistantStatus.taskLinkMissing'), {
          type: 'warning'
        })
      )
      persistCurrentSession()
      return false
    }

    const currentRoute = router.currentRoute.value
    const routeTarget = {
      path: '/app/game/install-tasks',
      query: {
        jobId
      }
    }
    if (currentRoute?.path === routeTarget.path) {
      const currentJobId = String(currentRoute?.query?.jobId || '').trim()
      if (currentJobId === jobId) {
        return true
      }
      await router.replace(routeTarget)
    } else {
      await router.push(routeTarget)
    }
    return true
  }

  function scheduleAgentTaskRefresh() {
    if (agentTaskRefreshTimer) return
    agentTaskRefreshTimer = setTimeout(() => {
      agentTaskRefreshTimer = null
      refreshAgentTasks({ silent: true })
    }, 300)
  }

  function applyAgentTaskUpdated(payload = {}) {
    const task = sanitizeIpcPayload(payload, null)
    if (!task?.taskId) {
      scheduleAgentTaskRefresh()
      return
    }
    if (task.sessionId && task.sessionId !== currentSessionId.value) {
      return
    }
    const existingIndex = agentTasks.value.findIndex((item) => item.taskId === task.taskId)
    if (existingIndex >= 0) {
      agentTasks.value.splice(existingIndex, 1, task)
    } else {
      agentTasks.value.unshift(task)
    }
    agentTasks.value = agentTasks.value
      .slice()
      .sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0))
      .slice(0, 10)

    appendAgentTaskTerminalFeedback(task)

    const currentPlan = sanitizeIpcPayload(installPlan.value, null)
    const taskPlan = getObjectField(sanitizeIpcPayload(task.plan, {}))
    const taskResult = getObjectField(sanitizeIpcPayload(task.result, {}))
    const taskStandardPreflight = getObjectField(taskResult.standardPreflight)
    if (Object.keys(taskStandardPreflight).length) {
      // 下载完成后的标准预检结果来自 task.result，需要同步回计划卡详情。
      taskPlan.standardPreflight = taskStandardPreflight
    }
    const currentAgentTaskId = String(currentPlan?.agentTaskId || currentPlan?.taskId || '').trim()
    const currentLinkedJobId = resolveInstallTaskJobId(currentPlan || {})
    const taskLinkedJobId = resolveTaskLinkedJobId(task)
    const sameAgentTask = currentAgentTaskId && currentAgentTaskId === task.taskId
    const sameInstallJob =
      currentLinkedJobId && taskLinkedJobId && currentLinkedJobId === taskLinkedJobId
    if (!currentPlan || (!sameAgentTask && !sameInstallJob)) {
      if (
        taskLinkedJobId &&
        ['completed', 'failed', 'cancelled', 'rolled_back'].includes(
          String(task.stage || '').trim()
        )
      ) {
        candidates.value = []
        syncPendingResultCount()
        persistCurrentSession()
      }
      return
    }

    const currentPreflight = JSON.stringify(currentPlan.standardPreflight || {})
    const nextPreflight = JSON.stringify(taskPlan.standardPreflight || {})
    const nextSubmitted = currentPlan.submitted === true || taskPlan.submitted === true
    const taskStage = String(task.stage || '').trim()
    const nextCompleted = taskStage === 'completed'
    const hasTaskLink =
      String(currentPlan.agentTaskId || currentPlan.taskId || '').trim() === task.taskId &&
      currentLinkedJobId === taskLinkedJobId
    if (
      currentPreflight === nextPreflight &&
      nextSubmitted &&
      hasTaskLink &&
      currentPlan.completed === nextCompleted
    ) {
      return
    }
    installPlan.value = {
      ...currentPlan,
      ...taskPlan,
      submitted: true,
      completed: currentPlan.completed === true || nextCompleted,
      agentTaskId: task.taskId || taskPlan.agentTaskId || currentPlan.agentTaskId || '',
      taskId: task.taskId || taskPlan.taskId || currentPlan.taskId || '',
      linkedJobId: taskLinkedJobId || taskPlan.linkedJobId || currentPlan.linkedJobId || ''
    }
    candidates.value = []
    syncPendingResultCount()
    persistCurrentSession()
  }

  function applyAgentTaskRetryResult(result = {}, actionName = '') {
    const agentResult = sanitizeIpcPayload(result?.agentResult, null)
    if (actionName !== 'retry' || !agentResult || typeof agentResult !== 'object') {
      messages.value.push(
        createMessage('assistant', result.message || uiMessage('assistantStatus.taskActionDone'))
      )
      return
    }

    if (Array.isArray(agentResult.candidates)) {
      candidates.value = agentResult.candidates
    }
    if (Object.prototype.hasOwnProperty.call(agentResult, 'installPlan')) {
      installPlan.value = agentResult.installPlan || null
    }
    syncPendingResultCount()

    messages.value.push(
      createMessage(
        'assistant',
        result.message ||
          agentResult.assistantMessage ||
          uiMessage('assistantStatus.analysisRetried'),
        {
          toolCalls: Array.isArray(agentResult.toolCalls) ? agentResult.toolCalls : [],
          confirmations: Array.isArray(agentResult.confirmations) ? agentResult.confirmations : []
        }
      )
    )
  }

  async function executeAgentTaskAction(task = {}, action = '') {
    const operationSessionId = currentSessionId.value
    const targetTask = sanitizeIpcPayload(task, {})
    const taskId = String(targetTask.taskId || '').trim()
    const actionName = String(action || '').trim()
    if (!taskId || !actionName || agentTaskActionBusyTaskId.value) {
      return false
    }

    if (actionName === 'rollback') {
      const confirmed = window.confirm(uiText('assistantStatus.confirmRollback'))
      if (!confirmed) return false
    }

    agentTaskActionBusyTaskId.value = taskId
    try {
      const response = await invokeSafe(
        `agent-task:${actionName}`,
        {
          taskId
        },
        {}
      )
      if (
        currentSessionId.value !== operationSessionId ||
        deletedSessionIds.value.includes(operationSessionId)
      )
        return false
      const result = sanitizeIpcPayload(response, {})
      if (result.success) {
        applyAgentTaskRetryResult(result, actionName)
        await refreshAgentTasks()
        await refreshInstallTaskSnapshot({ persist: false })
        persistCurrentSession()
        return true
      }

      appendOperationMessage(
        operationSessionId,
        createMessage(
          'assistant',
          result.message || uiMessage('assistantStatus.taskActionFailed'),
          {
            type: 'warning'
          }
        )
      )
      await refreshAgentTasks({ silent: true })
      persistCurrentSession()
      return false
    } catch (error) {
      appendOperationMessage(
        operationSessionId,
        createMessage(
          'assistant',
          uiText('ui.agentTaskOperationFailedValue', {
            value1: String(error?.message || uiText('tools.unknownError'))
          }),
          {
            type: 'warning'
          }
        )
      )
      persistCurrentSession()
      return false
    } finally {
      agentTaskActionBusyTaskId.value = ''
    }
  }

  function cancelAgentTask(task = {}) {
    return executeAgentTaskAction(task, 'cancel')
  }

  function retryAgentTask(task = {}) {
    return executeAgentTaskAction(task, 'retry')
  }

  function rollbackAgentTask(task = {}) {
    return executeAgentTaskAction(task, 'rollback')
  }

  function createPostRollbackActionKey(taskId = '', action = {}, actionType = '') {
    const executionPayload =
      action?.executionPayload && typeof action.executionPayload === 'object'
        ? action.executionPayload
        : {}
    const payloadFingerprint = JSON.stringify({
      id: action?.id || '',
      actionType,
      executionPayload
    })
    return [taskId || 'task', actionType || 'action', payloadFingerprint]
      .join(':')
      .replace(/\s+/g, ' ')
  }

  function findExistingPostRollbackConfirmation(actionKey = '') {
    const safeActionKey = String(actionKey || '').trim()
    if (!safeActionKey) return null
    for (const message of Array.isArray(messages.value) ? messages.value : []) {
      for (const confirmation of Array.isArray(message?.confirmations)
        ? message.confirmations
        : []) {
        if (confirmation?.postRollbackActionKey !== safeActionKey) continue
        const status = String(confirmation.status || 'pending').trim()
        if (['pending', 'approved'].includes(status)) {
          return confirmation
        }
      }
    }
    return null
  }

  function requestPostRollbackRepairAction(payload = {}) {
    const request = sanitizeIpcPayload(payload, {})
    const targetTask = sanitizeIpcPayload(request.task, {})
    const repairAction = sanitizeIpcPayload(request.action, {})
    const executionPayload =
      repairAction.executionPayload && typeof repairAction.executionPayload === 'object'
        ? repairAction.executionPayload
        : {}
    const actionType = String(
      executionPayload.actionType || repairAction.actionType || repairAction.type || ''
    ).trim()
    const taskId = resolveTaskId(targetTask)
    if (!actionType || !repairAction || typeof repairAction !== 'object') {
      messages.value.push(
        createMessage('assistant', uiMessage('assistantStatus.repairDataMissing'), {
          type: 'warning'
        })
      )
      persistCurrentSession()
      return false
    }

    const actionKey = createPostRollbackActionKey(taskId, repairAction, actionType)
    const existingConfirmation = findExistingPostRollbackConfirmation(actionKey)
    if (existingConfirmation) {
      messages.value.push(
        createMessage(
          'assistant',
          existingConfirmation.status === 'approved'
            ? uiText('assistantStatus.repairAlreadyApproved')
            : uiText('assistantStatus.repairAlreadyPending'),
          {
            type: 'warning'
          }
        )
      )
      persistCurrentSession()
      return false
    }

    const actionTitle =
      String(repairAction.title || '').trim() ||
      {
        domain_rebuild: uiText('assistantStatus.rebuildLedger'),
        uninstall_mod: uiText('assistantStatus.uninstallMod'),
        disable_mod: uiText('assistantStatus.disableMod')
      }[actionType] ||
      actionType
    const confirmation = {
      id: createId('confirm'),
      get title() {
        return uiText('ui.confirmFollowUpRollbackAction')
      },
      description:
        String(repairAction.message || repairAction.reason || '').trim() ||
        uiText('ui.thisOperationChangesLocalModStateOrTheDeploymentLedger'),
      toolName: 'vertex.conflict.execute_repair',
      permissionLevel: 'destructive',
      dangerous: true,
      requiresConfirmation: 'by_policy',
      allowGrant: false,
      postRollbackActionKey: actionKey,
      status: 'pending',
      mode: effectiveSelectedMode.value,
      sessionId: currentSessionId.value,
      createdAt: Date.now(),
      grantContext: {
        toolName: 'vertex.conflict.execute_repair',
        actionType
      },
      args: {
        action: repairAction,
        reason: 'agent_post_rollback_followup',
        sourceAgentTaskId: taskId
      }
    }

    messages.value.push(
      createMessage(
        'assistant',
        uiText('ui.followUpRollbackActionNeedsConfirmationValue', { value1: actionTitle }),
        {
          confirmations: [confirmation]
        }
      )
    )
    persistCurrentSession()
    return true
  }

  async function analyzeAgentTaskLogs(task = {}) {
    const targetTask = sanitizeIpcPayload(task, {})
    if (!canAnalyzeTaskLogs(targetTask)) {
      messages.value.push(
        createMessage('assistant', uiMessage('assistantStatus.logsMissing'), {
          type: 'warning'
        })
      )
      persistCurrentSession()
      return false
    }

    if (isProcessing.value) {
      messages.value.push(
        createMessage('assistant', uiMessage('assistantStatus.analysisBusy'), {
          type: 'warning'
        })
      )
      persistCurrentSession()
      return false
    }

    await sendMessage(createTaskLogAnalysisPrompt(targetTask))
    return true
  }

  function resetAgentTasks() {
    agentTasks.value = []
    agentTaskTerminalFeedbackKeys.clear()
  }

  onScopeDispose(() => {
    ++agentTaskRequestSerial
    clearTimeout(agentTaskRefreshTimer)
  })

  return {
    agentTasks,
    agentTaskLoading,
    agentTaskActionBusyTaskId,
    agentTaskSummary,
    rebuildAgentTaskTerminalFeedbackKeys,
    refreshAgentTasks,
    openInstallTaskDetail,
    scheduleAgentTaskRefresh,
    applyAgentTaskUpdated,
    cancelAgentTask,
    retryAgentTask,
    rollbackAgentTask,
    requestPostRollbackRepairAction,
    analyzeAgentTaskLogs,
    resetAgentTasks
  }
}
