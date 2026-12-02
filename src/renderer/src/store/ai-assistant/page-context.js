import ipcRenderer, { invokeSafe } from '@renderer/common/ipcRenderer.js'
import { computed, ref, onScopeDispose } from 'vue'
import { sanitizeIpcPayload } from '@renderer/utils/ipc-payload.js'
import {
  formatAiPageContextTitle,
  mergeInstallTaskSummaryIntoContext,
  normalizeInstallTaskSummary
} from '@shared/ai/conversation/ai-agent-page-context.js'
import { createId } from './messages.js'

export function useAssistantPageContext(session, { persistCurrentSession, persistAssistantState }) {
  const { currentSessionId, deletedSessionIds } = session

  const currentContextSnapshot = ref({})

  let sourceInstallTaskSummaryTimer = null

  let sourceInstallTaskSummarySerial = 0

  let latestInstallTaskSnapshot

  const contextTitle = computed(() => formatAiPageContextTitle(currentContextSnapshot.value))

  function setContextSnapshot(context = {}) {
    currentContextSnapshot.value = sanitizeIpcPayload(
      mergeInstallTaskSummaryIntoContext(context, latestInstallTaskSnapshot),
      {}
    )
  }

  function applyInstallTaskSnapshot(summary = {}, options = {}) {
    const nextInstallTask = normalizeInstallTaskSummary(summary)
    latestInstallTaskSnapshot = nextInstallTask
    const previousInstallTask = sanitizeIpcPayload(currentContextSnapshot.value?.installTask, {})
    const changed = JSON.stringify(previousInstallTask) !== JSON.stringify(nextInstallTask)
    if (!changed) {
      return false
    }
    setContextSnapshot({
      ...currentContextSnapshot.value,
      installTask: nextInstallTask
    })
    if (options?.persist !== false) {
      persistCurrentSession()
    }
    return true
  }

  async function refreshInstallTaskSnapshot(options = {}) {
    const requestSerial = ++sourceInstallTaskSummarySerial
    try {
      const summary = await ipcRenderer.invoke('source-install-task:summary', {})
      if (requestSerial !== sourceInstallTaskSummarySerial) return false
      return applyInstallTaskSnapshot(summary, options)
    } catch {
      // 这里静默失败，避免任务摘要读取问题阻断 AI 助手主流程
      if (requestSerial !== sourceInstallTaskSummarySerial) return false
      return false
    }
  }

  function scheduleInstallTaskSnapshotRefresh() {
    if (sourceInstallTaskSummaryTimer) return
    sourceInstallTaskSummaryTimer = setTimeout(() => {
      sourceInstallTaskSummaryTimer = null
      refreshInstallTaskSnapshot()
    }, 300)
  }

  async function refreshCurrentPageContext(options = {}) {
    const operationSessionId = currentSessionId.value
    try {
      const response = await invokeSafe(
        'ai-assistant-window:sync-context',
        {
          requestId: createId('context'),
          reason: options?.reason || 'send-message'
        },
        {}
      )
      if (
        currentSessionId.value !== operationSessionId ||
        deletedSessionIds.value.includes(operationSessionId)
      )
        return false
      if (response?.success !== true) return false

      const context = sanitizeIpcPayload(response.context, null)
      if (!context || typeof context !== 'object') return false

      setContextSnapshot(context)
      if (options?.persist !== false) {
        persistAssistantState()
      }
      return true
    } catch (error) {
      if (options?.silent !== true) {
        console.error('同步 AI 助手上下文失败:', error)
      }
      return false
    }
  }

  onScopeDispose(() => {
    ++sourceInstallTaskSummarySerial
    clearTimeout(sourceInstallTaskSummaryTimer)
  })

  return {
    currentContextSnapshot,
    contextTitle,
    setContextSnapshot,
    refreshInstallTaskSnapshot,
    scheduleInstallTaskSnapshotRefresh,
    refreshCurrentPageContext
  }
}
