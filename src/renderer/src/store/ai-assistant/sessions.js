import ipcRenderer, { invokeSafe } from '@renderer/common/ipcRenderer.js'
import { ref } from 'vue'
import { rebaseAssistantSnapshot } from '@shared/ai/conversation/ai-assistant-snapshot.js'
import { sanitizeIpcPayload } from '@renderer/utils/ipc-payload.js'
import { normalizeAiAgentAuthorizationMode } from '@shared/ai/config/ai-agent-config.js'
import {
  DEFAULT_AI_AGENT_SESSION_TITLE,
  normalizeAiAgentSessionTitle
} from '@shared/ai/conversation/ai-agent-session-title.js'
import { resolveAiAssistantModelSelection } from '@shared/ai/conversation/ai-assistant-store-persist.js'
import { uiText, createId } from './messages.js'
import {
  toTrimmedString as toSafeStoreText,
  objectOrEmpty as getObjectField
} from '@shared/utils/values.js'

function getInstallPlanSnapshotKey(plan = {}) {
  if (!plan || typeof plan !== 'object') return ''
  const payload = getObjectField(
    plan.sourceInstallTaskPayload || plan.sourceInstallTaskPayloadDraft
  )
  const firstEntry = Array.isArray(payload.items) ? getObjectField(payload.items[0]) : {}
  const entryItem = getObjectField(firstEntry.item)
  const entryMeta = getObjectField(firstEntry.meta)
  const installPayload = getObjectField(entryMeta.installPayload)
  const source = toSafeStoreText(
    plan.source || plan.sourcePlatform || payload.source || entryItem.sourcePlatform
  ).toLowerCase()
  const identity = toSafeStoreText(
    plan.sourceModId ||
      plan.modId ||
      installPayload.modId ||
      installPayload.modReference ||
      entryItem.sourceModId ||
      plan.modName ||
      plan.name
  ).toLowerCase()
  const version = toSafeStoreText(
    plan.sourceFileId ||
      plan.fileId ||
      installPayload.fileId ||
      entryItem.sourceFileId ||
      plan.version ||
      plan.fileName
  ).toLowerCase()
  return [source, identity, version].filter(Boolean).join(':')
}

function hasSubmittedInstallPlanState(plan = {}) {
  if (!plan || typeof plan !== 'object') return false
  return Boolean(
    plan.submitted === true ||
      plan.completed === true ||
      toSafeStoreText(plan.agentTaskId || plan.taskId || plan.linkedJobId)
  )
}

function shouldKeepCurrentInstallPlanSnapshot(
  currentPlan = null,
  incomingPlan = null,
  sameSession = true
) {
  if (!sameSession || !hasSubmittedInstallPlanState(currentPlan)) return false
  if (hasSubmittedInstallPlanState(incomingPlan)) return false
  if (!incomingPlan) return true
  const currentKey = getInstallPlanSnapshotKey(currentPlan)
  const incomingKey = getInstallPlanSnapshotKey(incomingPlan)
  return Boolean(currentKey && incomingKey && currentKey === incomingKey)
}

export function createAssistantSessionState() {
  return {
    currentSessionId: ref(createId('session')),
    currentSessionTitle: ref(DEFAULT_AI_AGENT_SESSION_TITLE),
    sessionHistory: ref([]),
    messages: ref([]),
    candidates: ref([]),
    installPlan: ref(null),
    deletedSessionIds: ref([])
  }
}

export function useAssistantSessions(
  session,
  {
    pageContext,
    model,
    tasks,
    persistAssistantState,
    syncPendingResultCount,
    chatIsActive,
    cancelSessionExecution
  }
) {
  const {
    currentSessionId,
    currentSessionTitle,
    sessionHistory,
    messages,
    candidates,
    installPlan,
    deletedSessionIds
  } = session
  const { currentContextSnapshot, setContextSnapshot } = pageContext
  const { selectedMode, selectedModel, selectedModelConfigBasis, runtimeStatus } = model
  const { resetAgentTasks, rebuildAgentTaskTerminalFeedbackKeys, refreshAgentTasks } = tasks

  let synchronizedSnapshot = {}

  let snapshotSync = null

  let snapshotDirty = false

  function buildSessionTitle() {
    return normalizeAiAgentSessionTitle(currentSessionTitle.value, DEFAULT_AI_AGENT_SESSION_TITLE)
  }

  function createAssistantStoreSnapshot() {
    return sanitizeIpcPayload(
      {
        currentSessionId: currentSessionId.value,
        currentSessionTitle: currentSessionTitle.value,
        currentContextSnapshot: currentContextSnapshot.value,
        sessionHistory: sessionHistory.value,
        messages: messages.value,
        candidates: candidates.value,
        installPlan: installPlan.value,
        selectedModel: selectedModel.value,
        selectedModelConfigBasis: selectedModelConfigBasis.value,
        selectedMode: selectedMode.value,
        deletedSessionIds: deletedSessionIds.value,
        revision: Number(synchronizedSnapshot.revision || 0),
        updatedAt: Date.now()
      },
      {}
    )
  }

  function publishAssistantStoreSnapshot() {
    snapshotDirty = true
    void flushAssistantStoreSnapshot().catch(() => {})
  }

  function flushAssistantStoreSnapshot() {
    if (snapshotSync) return snapshotSync
    snapshotSync = (async () => {
      let conflicts = 0
      while (snapshotDirty) {
        snapshotDirty = false
        const base = synchronizedSnapshot
        const snapshot = createAssistantStoreSnapshot()
        const response = await invokeSafe(
          'ai-assistant-window:sync-store-snapshot',
          {
            snapshot,
            baseRevision: Number(base.revision || 0),
            allowEmpty: true
          },
          {}
        )
        if (!response?.snapshot)
          throw new Error(uiText('ui.conversationSyncIsTemporarilyUnavailablePleaseTryAgain'))
        if (response.conflict) {
          if (++conflicts > 3)
            throw new Error(uiText('ui.thisConversationIsBeingUpdatedInAnotherWindowTryAgain'))
          const rebased = rebaseAssistantSnapshot(
            base,
            createAssistantStoreSnapshot(),
            response.snapshot
          )
          synchronizedSnapshot = response.snapshot
          applyAssistantStoreSnapshot(rebased, { persist: false, rebased: true })
          snapshotDirty = true
        } else {
          synchronizedSnapshot = response.snapshot
        }
      }
      return synchronizedSnapshot
    })().finally(() => {
      snapshotSync = null
    })
    return snapshotSync
  }

  async function syncAssistantStoreSnapshot(options = {}) {
    persistCurrentSession()
    void options
    snapshotDirty = true
    return await flushAssistantStoreSnapshot()
  }

  function applyAssistantStoreSnapshot(snapshot = {}, options = {}) {
    const safeSnapshot = sanitizeIpcPayload(snapshot, {})
    if (!snapshot || !Object.keys(safeSnapshot).length) return false
    if (
      !options.rebased &&
      Number(safeSnapshot.revision || 0) < Number(synchronizedSnapshot.revision || 0)
    )
      return false
    if (!options.rebased) synchronizedSnapshot = safeSnapshot
    deletedSessionIds.value = [
      ...new Set([...deletedSessionIds.value, ...(safeSnapshot.deletedSessionIds || [])])
    ]
    const hasSnapshotField = (field) => Object.prototype.hasOwnProperty.call(safeSnapshot, field)
    const previousSessionId = String(currentSessionId.value || '').trim()

    if (
      hasSnapshotField('currentSessionId') &&
      String(safeSnapshot.currentSessionId || '').trim()
    ) {
      currentSessionId.value = String(safeSnapshot.currentSessionId || '').trim()
    }
    if (hasSnapshotField('currentSessionTitle')) {
      currentSessionTitle.value = normalizeAiAgentSessionTitle(
        safeSnapshot.currentSessionTitle,
        DEFAULT_AI_AGENT_SESSION_TITLE
      )
    }
    if (hasSnapshotField('currentContextSnapshot')) {
      setContextSnapshot(safeSnapshot.currentContextSnapshot)
    }
    if (hasSnapshotField('sessionHistory')) {
      sessionHistory.value = sanitizeIpcPayload(safeSnapshot.sessionHistory, [])
    }
    if (hasSnapshotField('messages')) {
      messages.value = sanitizeIpcPayload(safeSnapshot.messages, [])
    }
    if (hasSnapshotField('candidates')) {
      candidates.value = sanitizeIpcPayload(safeSnapshot.candidates, [])
    }
    if (hasSnapshotField('installPlan')) {
      const incomingPlan = sanitizeIpcPayload(safeSnapshot.installPlan, null)
      const incomingSessionId = String(safeSnapshot.currentSessionId || '').trim()
      const sameSession = !incomingSessionId || incomingSessionId === previousSessionId
      if (!shouldKeepCurrentInstallPlanSnapshot(installPlan.value, incomingPlan, sameSession)) {
        installPlan.value = incomingPlan
      }
    }
    if (hasSnapshotField('selectedModel')) {
      const modelSelection = resolveAiAssistantModelSelection({
        selectedModel: safeSnapshot.selectedModel || selectedModel.value,
        selectedModelConfigBasis: hasSnapshotField('selectedModelConfigBasis')
          ? safeSnapshot.selectedModelConfigBasis
          : '',
        configuredModel: runtimeStatus.value.model
      })
      selectedModel.value = modelSelection.selectedModel
      selectedModelConfigBasis.value = modelSelection.selectedModelConfigBasis
    } else if (hasSnapshotField('selectedModelConfigBasis')) {
      selectedModelConfigBasis.value = String(safeSnapshot.selectedModelConfigBasis || '').trim()
    }
    if (hasSnapshotField('selectedMode')) {
      selectedMode.value = normalizeAiAgentAuthorizationMode(
        safeSnapshot.selectedMode || selectedMode.value
      )
    }
    rebuildAgentTaskTerminalFeedbackKeys()
    syncPendingResultCount()
    if (options?.persist !== false) {
      persistAssistantState()
      publishAssistantStoreSnapshot()
    }
    return true
  }

  async function refreshAssistantStoreSnapshot() {
    try {
      const response = await ipcRenderer.invoke('ai-assistant-window:get-store-snapshot')
      const snapshot = sanitizeIpcPayload(response?.snapshot || response, null)
      return applyAssistantStoreSnapshot(snapshot, { persist: false })
    } catch {
      return false
    }
  }

  function persistCurrentSession() {
    if (!messages.value.length) return
    if (deletedSessionIds.value.includes(currentSessionId.value)) return

    const snapshot = sanitizeIpcPayload(
      {
        id: currentSessionId.value,
        title: buildSessionTitle(),
        updatedAt: Date.now(),
        context: currentContextSnapshot.value,
        messages: messages.value,
        candidates: candidates.value,
        installPlan: installPlan.value
      },
      {}
    )
    const nextHistory = sessionHistory.value.filter((session) => session.id !== snapshot.id)
    sessionHistory.value = [snapshot, ...nextHistory].slice(0, 20)
    persistAssistantState()
    publishAssistantStoreSnapshot()
  }

  function startNewSession(context = currentContextSnapshot.value) {
    persistCurrentSession()
    setContextSnapshot(context)
    currentSessionId.value = createId('session')
    currentSessionTitle.value = DEFAULT_AI_AGENT_SESSION_TITLE
    messages.value = []
    candidates.value = []
    installPlan.value = null
    resetAgentTasks()
    syncPendingResultCount()
    persistAssistantState()
    publishAssistantStoreSnapshot()
    refreshAgentTasks()
  }

  function loadSession(sessionId = '') {
    persistCurrentSession()
    const target = sessionHistory.value.find((session) => session.id === sessionId)
    if (!target) return

    currentSessionId.value = target.id
    currentSessionTitle.value = normalizeAiAgentSessionTitle(
      target.title,
      DEFAULT_AI_AGENT_SESSION_TITLE
    )
    setContextSnapshot(target.context)
    messages.value = sanitizeIpcPayload(target.messages, [])
    candidates.value = sanitizeIpcPayload(target.candidates, [])
    installPlan.value = sanitizeIpcPayload(target.installPlan, null)
    rebuildAgentTaskTerminalFeedbackKeys()
    syncPendingResultCount()
    publishAssistantStoreSnapshot()
    refreshAgentTasks()
  }

  function deleteSession(sessionId = '', context = currentContextSnapshot.value) {
    if (!sessionId) return
    deletedSessionIds.value = [...new Set([...deletedSessionIds.value, sessionId])]
    cancelSessionExecution(sessionId)

    const shouldResetCurrentSession = currentSessionId.value === sessionId
    sessionHistory.value = sessionHistory.value.filter((session) => session.id !== sessionId)

    if (shouldResetCurrentSession) {
      setContextSnapshot(context)
      currentSessionId.value = createId('session')
      currentSessionTitle.value = DEFAULT_AI_AGENT_SESSION_TITLE
      messages.value = []
      candidates.value = []
      installPlan.value = null
      resetAgentTasks()
      syncPendingResultCount()
      refreshAgentTasks()
    }

    persistAssistantState()
    publishAssistantStoreSnapshot({ allowEmpty: true })
  }

  function appendOperationMessage(sessionId, message) {
    if (deletedSessionIds.value.includes(sessionId)) return
    if (currentSessionId.value === sessionId) messages.value.push(message)
    else {
      const session = sessionHistory.value.find((item) => item.id === sessionId)
      if (!session) return
      sessionHistory.value = sessionHistory.value.map((item) =>
        item.id === sessionId
          ? { ...item, messages: [...item.messages, message], updatedAt: Date.now() }
          : item
      )
    }
    persistAssistantState()
    publishAssistantStoreSnapshot()
  }

  function receiveWindowSnapshot(payload) {
    if (snapshotSync || chatIsActive()) return
    const snapshot = sanitizeIpcPayload(payload?.snapshot || payload, null)
    applyAssistantStoreSnapshot(snapshot, { persist: false })
  }

  return {
    createAssistantStoreSnapshot,
    publishAssistantStoreSnapshot,
    syncAssistantStoreSnapshot,
    applyAssistantStoreSnapshot,
    refreshAssistantStoreSnapshot,
    persistCurrentSession,
    startNewSession,
    loadSession,
    deleteSession,
    appendOperationMessage,
    receiveWindowSnapshot
  }
}
