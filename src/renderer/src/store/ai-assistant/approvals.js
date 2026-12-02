import { invokeSafe } from '@renderer/common/ipcRenderer.js'
import { uiMessage } from '@renderer/i18n/message.js'
import { ref } from 'vue'
import { $message } from '@renderer/common/message.js'
import { sanitizeIpcPayload } from '@renderer/utils/ipc-payload.js'
import { buildAiAgentToolResultSummary } from '@shared/ai/tools/ai-agent-tool-loop.js'
import { formatAgentScriptResult } from '@shared/ai/tools/ai-agent-script.js'
import { uiText, createId, createMessage } from './messages.js'

export function useAssistantApprovals(
  session,
  {
    sessions,
    tasks,
    pageContext,
    currentExecutionId,
    isProcessing,
    refreshRuntimeStatus,
    sendMessage,
    startProcessing,
    stopProcessing,
    syncPendingResultCount
  }
) {
  const { currentSessionId, deletedSessionIds, messages, installPlan, candidates } = session
  const { appendOperationMessage, persistCurrentSession } = sessions
  const { refreshAgentTasks } = tasks
  const { refreshInstallTaskSnapshot } = pageContext

  const submittingPlan = ref(false)

  function updateConfirmationStatus(confirmationId = '', patch = {}) {
    const safeConfirmationId = String(confirmationId || '').trim()
    if (!safeConfirmationId) return

    messages.value = messages.value.map((message) => {
      if (!Array.isArray(message.confirmations) || !message.confirmations.length) {
        return message
      }
      return {
        ...message,
        confirmations: message.confirmations.map((item) =>
          item?.id === safeConfirmationId
            ? {
                ...item,
                ...patch
              }
            : item
        )
      }
    })
  }

  function appendManualInstallConfirmationMessage(plan = installPlan.value) {
    const targetPlan = sanitizeIpcPayload(plan, {})
    if (targetPlan && Object.keys(targetPlan).length) {
      installPlan.value = {
        ...targetPlan,
        requiresManualConfirmation: true
      }
    }
    syncPendingResultCount()
  }

  // 只看同一条回复里的其他确认：更早轮次里用户没处理的卡片不应挡住本次续跑。
  function hasPendingAgentConfirmations(confirmationId = '') {
    const owner = messages.value.find((message) =>
      (Array.isArray(message.confirmations) ? message.confirmations : []).some(
        (item) => item?.id === confirmationId
      )
    )
    return Boolean(
      owner?.confirmations?.some(
        (item) => item?.id !== confirmationId && (!item?.status || item.status === 'pending')
      )
    )
  }

  // 用户在确认卡上批准的操作执行完后，智能体接着完成原任务（核验、继续剩余步骤、汇报）。
  // 用户取消或确认已失效时不续跑；同一轮还有其他待确认操作时，等全部处理完再续跑。
  function resumeAgentAfterConfirmation(confirmationId = '', result = {}, sessionId = '') {
    const id = String(confirmationId || '').trim()
    if (!id || ['cancelled', 'confirmation_expired'].includes(result?.errorCode)) return false
    setTimeout(() => {
      if (currentSessionId.value !== sessionId || deletedSessionIds.value.includes(sessionId))
        return
      if (hasPendingAgentConfirmations(id)) return
      sendMessage('继续完成刚才的任务', { continuation: { confirmationId: id } }).catch(() => {})
    }, 0)
    return true
  }

  async function submitInstallPlan(options = {}) {
    const operationSessionId = currentSessionId.value
    const targetPlan = sanitizeIpcPayload(options?.plan || installPlan.value, null)
    if (!targetPlan || submittingPlan.value) return false

    submittingPlan.value = true
    try {
      const response = await invokeSafe(
        'ai-agent:confirm-tool',
        {
          confirmationId: targetPlan.confirmationId,
          sessionId: currentSessionId.value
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
        const linkedJobId = result.jobId || targetPlan.linkedJobId || ''
        installPlan.value = {
          ...targetPlan,
          submitted: true,
          agentTaskId: result.agentTaskId || result.taskId || targetPlan.agentTaskId || '',
          taskId: result.taskId || result.agentTaskId || targetPlan.taskId || '',
          linkedJobId
        }
        candidates.value = []
        syncPendingResultCount()
        await refreshInstallTaskSnapshot()
        await refreshAgentTasks({ silent: true })
        $message.success(uiMessage('modBrowser.queued'))
        appendOperationMessage(
          operationSessionId,
          createMessage(
            'assistant',
            linkedJobId
              ? uiMessage('assistantStatus.viewProgress')
              : uiMessage('assistantStatus.progressAfterSync')
          )
        )
        return true
      }

      appendOperationMessage(
        operationSessionId,
        createMessage('assistant', result.message || uiMessage('assistantStatus.taskNotReady'), {
          type: 'warning'
        })
      )
      return false
    } finally {
      submittingPlan.value = false
      persistCurrentSession()
    }
  }

  async function confirmSourceCredentialAction(targetConfirmation = {}) {
    const confirmationId = String(targetConfirmation.id || '').trim()
    const toolName = String(targetConfirmation.toolName || '').trim()
    const secretInput = sanitizeIpcPayload(targetConfirmation.secretInput, {})
    if (!confirmationId || toolName !== 'vertex.source_credential.configure') return false

    updateConfirmationStatus(confirmationId, {
      status: 'approved',
      approvedAt: Date.now()
    })

    try {
      const response = await invokeSafe(
        'ai-agent:confirm-tool',
        {
          confirmationId,
          grantScope: targetConfirmation.grantScope,
          sessionId: currentSessionId.value,
          executionId: targetConfirmation.executionId || currentExecutionId.value,
          secretInput
        },
        {}
      )
      const result = sanitizeIpcPayload(response, {})
      if (result.success) {
        updateConfirmationStatus(confirmationId, {
          message: result.message || uiText('ui.sourceAPIKeySaved')
        })
        messages.value.push(
          createMessage('assistant', result.message || uiMessage('ui.sourceAPIKeySaved'))
        )
        await refreshRuntimeStatus()
        persistCurrentSession()
        // 授权补齐后，智能体接着完成刚才因缺少凭据而中断的查询。
        resumeAgentAfterConfirmation(confirmationId, result, currentSessionId.value)
        return true
      }

      updateConfirmationStatus(confirmationId, {
        status: 'failed',
        message: result.message || uiText('ui.couldNotSaveSourceAPIKey')
      })
      messages.value.push(
        createMessage('assistant', result.message || uiMessage('ui.couldNotSaveSourceAPIKey'), {
          type: 'warning'
        })
      )
      persistCurrentSession()
      return false
    } catch (error) {
      const message = uiText('ui.couldNotSaveSourceAPIKeyValue', {
        value1: String(error?.message || uiText('tools.unknownError'))
      })
      updateConfirmationStatus(confirmationId, {
        status: 'failed',
        message
      })
      messages.value.push(createMessage('assistant', message, { type: 'warning' }))
      persistCurrentSession()
      return false
    }
  }

  async function confirmAgentAction(confirmation = {}) {
    const target = sanitizeIpcPayload(confirmation, {})
    if (!target.id || ['approved', 'running', 'completed'].includes(target.status)) return false
    if (target.toolName === 'vertex.source_credential.configure')
      return confirmSourceCredentialAction(target)
    return confirmGenericAgentToolAction(target)
  }

  async function confirmGenericAgentToolAction(targetConfirmation = {}) {
    const operationSessionId = currentSessionId.value
    const confirmationId = String(targetConfirmation.id || '').trim()
    const toolName = String(targetConfirmation.toolName || '').trim()
    if (!confirmationId) return false
    const isScript = toolName === 'vertex.script.run'
    if (isScript && isProcessing.value) return false
    const scriptExecutionId = isScript ? createId('script') : ''
    if (!toolName) {
      updateConfirmationStatus(confirmationId, {
        status: 'failed',
        message: uiText('ui.theAuthorizationRequestHasNoToolNameExecutionCannotContinue')
      })
      appendOperationMessage(
        operationSessionId,
        createMessage(
          'assistant',
          uiMessage('ui.theAuthorizationRequestHasNoToolNameExecutionCannotContinue'),
          {
            type: 'warning'
          }
        )
      )
      persistCurrentSession()
      return false
    }

    updateConfirmationStatus(confirmationId, {
      status: isScript ? 'running' : 'approved',
      approvedAt: Date.now(),
      grantScope: targetConfirmation.grantScope || ''
    })

    if (isScript) {
      currentExecutionId.value = scriptExecutionId
      startProcessing([uiMessage('assistantStatus.runningScript')])
    }
    try {
      const response = await invokeSafe(
        'ai-agent:confirm-tool',
        {
          confirmationId,
          grantScope: targetConfirmation.grantScope,
          sessionId: currentSessionId.value,
          executionId:
            scriptExecutionId || targetConfirmation.executionId || currentExecutionId.value
        },
        {}
      )
      if (
        currentSessionId.value !== operationSessionId ||
        deletedSessionIds.value.includes(operationSessionId)
      )
        return false
      const result = sanitizeIpcPayload(response, {})
      const toolCalls = [
        {
          name: toolName,
          arguments: buildAiAgentToolResultSummary(targetConfirmation.args),
          success: result.success === true,
          errorCode: result.errorCode,
          message: result.message,
          resultSummary: buildAiAgentToolResultSummary(result)
        }
      ]
      if (isScript) {
        updateConfirmationStatus(confirmationId, {
          status: result.success
            ? 'completed'
            : result.errorCode === 'cancelled'
              ? 'cancelled'
              : 'failed',
          message: result.message
        })
        appendOperationMessage(
          operationSessionId,
          createMessage('assistant', formatAgentScriptResult(result), {
            type: result.success ? undefined : 'warning',
            toolCalls
          })
        )
        persistCurrentSession()
        resumeAgentAfterConfirmation(confirmationId, result, operationSessionId)
        return result.success === true
      }
      if (result.success) {
        await refreshAgentTasks({ silent: true })
        const grantResult = result.grantResult || null
        if (grantResult?.success === false) {
          appendOperationMessage(
            operationSessionId,
            createMessage('assistant', grantResult.message, { type: 'warning' })
          )
        }
        if (grantResult?.success) {
          updateConfirmationStatus(confirmationId, {
            grantId: grantResult.grant?.id,
            grantScope: targetConfirmation.grantScope || ''
          })
        }
        appendOperationMessage(
          operationSessionId,
          createMessage(
            'assistant',
            result.message || uiMessage('assistantStatus.actionConfirmed'),
            {
              toolCalls
            }
          )
        )
        persistCurrentSession()
        resumeAgentAfterConfirmation(confirmationId, result, operationSessionId)
        return true
      }

      updateConfirmationStatus(confirmationId, {
        status: 'failed',
        message: result.message || uiText('ui.theConfirmedOperationFailed')
      })
      appendOperationMessage(
        operationSessionId,
        createMessage('assistant', result.message || uiMessage('ui.theConfirmedOperationFailed'), {
          type: 'warning',
          toolCalls
        })
      )
      persistCurrentSession()
      resumeAgentAfterConfirmation(confirmationId, result, operationSessionId)
      return false
    } catch (error) {
      const message = uiText('ui.confirmedOperationFailedValue', {
        value1: String(error?.message || uiText('tools.unknownError'))
      })
      updateConfirmationStatus(confirmationId, {
        status: 'failed',
        message
      })
      appendOperationMessage(
        operationSessionId,
        createMessage('assistant', message, { type: 'warning' })
      )
      persistCurrentSession()
      return false
    } finally {
      if (isScript && currentExecutionId.value === scriptExecutionId) stopProcessing()
    }
  }

  async function cancelAgentConfirmation(confirmation = {}) {
    const targetConfirmation = sanitizeIpcPayload(confirmation, {})
    const confirmationId = String(targetConfirmation.id || '').trim()
    if (!confirmationId) return

    updateConfirmationStatus(confirmationId, {
      status: 'cancelled',
      cancelledAt: Date.now()
    })
    messages.value.push(
      createMessage('assistant', uiMessage('assistantStatus.approvalCancelled'), {
        type: 'warning'
      })
    )
    persistCurrentSession()

    const executionId = String(targetConfirmation.executionId || '').trim()
    try {
      await invokeSafe(
        'ai-agent:confirm-tool',
        {
          confirmationId,
          sessionId: currentSessionId.value,
          cancel: true
        },
        {}
      )
    } catch (error) {
      console.warn('[AI Assistant] 确认撤销通知失败：', error?.message || error)
    }
    if (executionId) {
      try {
        await invokeSafe('ai-agent:cancel', { executionId, reason: 'confirmation_rejected' }, {})
      } catch (error) {
        console.warn('[AI Assistant] 拒绝确认时通知主进程取消失败：', error?.message || error)
      }
    }
  }

  return {
    submittingPlan,
    appendManualInstallConfirmationMessage,
    submitInstallPlan,
    confirmAgentAction,
    cancelAgentConfirmation
  }
}
