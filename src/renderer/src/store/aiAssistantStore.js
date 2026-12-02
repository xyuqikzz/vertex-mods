import ipcRenderer, { invokeSafe } from '@renderer/common/ipcRenderer.js'
import { uiMessage, resolveUiMessage } from '@renderer/i18n/message.js'
import { sanitizeUserApiConfig } from '@shared/account/user-config-policy.js'
import { computed, ref, onScopeDispose } from 'vue'
import { classifyAiAgentError } from '@shared/ai/conversation/ai-agent-error.js'
import { resolveAiAgentOutcome } from '@shared/ai/conversation/ai-agent-outcome.js'
import { defineStore } from 'pinia'
import { $message } from '@renderer/common/message.js'
import { sanitizeIpcPayload } from '@renderer/utils/ipc-payload.js'
import { requestSystemConfigSettings } from '@renderer/utils/config-request.js'
import {
  AI_AGENT_AUTHORIZATION_MODES,
  normalizeAiAgentAuthorizationMode
} from '@shared/ai/config/ai-agent-config.js'
import {
  AI_AGENT_CHAT_DELTA_CHANNEL,
  AI_AGENT_SESSION_TITLE_CHANNEL,
  invokeAiAgentChatChannel
} from '@shared/ipc/ai-agent-ipc-channels.js'
import {
  isDefaultAiAgentSessionTitle,
  normalizeAiAgentSessionTitle
} from '@shared/ai/conversation/ai-agent-session-title.js'
import {
  createAiAssistantPersistOptions,
  resolveAiAssistantModelSelection
} from '@shared/ai/conversation/ai-assistant-store-persist.js'
import {
  applyAiAgentStreamingDelta,
  finalizeAiAgentStreamingAssistantMessage
} from '@shared/ai/conversation/ai-agent-streaming-message.js'
import { buildAiAgentRecoverableContext } from '@shared/ai/conversation/ai-agent-recoverable-context.js'
import {
  buildAiAgentConversationHistory,
  sanitizeForModel
} from '@shared/ai/tools/ai-agent-tool-loop.js'
import {
  AUTO_INSTALL_DECISION_MAX_ATTEMPTS,
  buildInstallDecisionPrompt,
  shouldAutoContinueInstallDecision,
  shouldRetryAutoInstallDecision,
  shouldAutoSubmitReadyInstallPlan,
  shouldRequestManualInstallConfirmation
} from '@shared/ai/installation/ai-install-decision-auto.js'
import { createAssistantSessionState, useAssistantSessions } from './ai-assistant/sessions.js'
import { useAssistantTasks } from './ai-assistant/task-tracking.js'
import { useAssistantApprovals } from './ai-assistant/approvals.js'
import { useAssistantPageContext } from './ai-assistant/page-context.js'
import { uiText, createId, createMessage } from '@renderer/store/ai-assistant/messages.js'
import {
  toTrimmedString as toSafeStoreText,
  toSafeNumber as toSafeStoreNumber,
  objectOrEmpty as getObjectField
} from '@shared/utils/values.js'

export const AI_ASSISTANT_MODES = Object.freeze([
  {
    value: AI_AGENT_AUTHORIZATION_MODES.SAFE,
    get label() {
      return uiText('ui.safeMode')
    },
    get shortLabel() {
      return uiText('ui.safe')
    },
    get description() {
      return uiText('ui.readAndCreatePlansOnly')
    }
  },
  {
    value: AI_AGENT_AUTHORIZATION_MODES.SEMI_AUTO,
    get label() {
      return uiText('ui.confirmExecution')
    },
    get shortLabel() {
      return uiText('ui.confirm')
    },
    get description() {
      return uiText('ui.confirmBeforeExecutingActions')
    }
  },
  {
    value: AI_AGENT_AUTHORIZATION_MODES.FULL_AUTO,
    get label() {
      return uiText('ui.fullAccess')
    },
    get shortLabel() {
      return uiText('ui.fullAccess')
    },
    get description() {
      return uiText('ui.executeAutomaticallyWhenSafetyConstraintsAreMet')
    }
  }
])

function createAssistantWindowState(patch = {}) {
  const source = patch && typeof patch === 'object' ? patch : {}
  const taskSummary =
    source.agentTaskSummary && typeof source.agentTaskSummary === 'object'
      ? source.agentTaskSummary
      : {}

  return {
    open: source.open === true,
    visible: source.visible === true,
    focused: source.focused === true,
    dockMode: String(source.dockMode || 'closed').trim() || 'closed',
    dockInset: Math.max(0, Math.round(Number(source.dockInset) || 0)),
    isProcessing: source.isProcessing === true,
    statusLabel: String(source.statusLabel || '').trim(),
    statusTone: String(source.statusTone || '').trim(),
    pendingResultCount: Math.max(0, Number(source.pendingResultCount || 0)),
    agentTaskSummary: {
      total: Math.max(0, Number(taskSummary.total || 0)),
      active: Math.max(0, Number(taskSummary.active || 0)),
      failed: Math.max(0, Number(taskSummary.failed || 0))
    },
    currentSessionTitle: String(source.currentSessionTitle || '').trim(),
    context: sanitizeIpcPayload(source.context || null, null)
  }
}

function invokeAiAgentChat(payload = {}) {
  return invokeAiAgentChatChannel((channel, requestPayload) => {
    return ipcRenderer.invoke(channel, requestPayload)
  }, payload)
}

function normalizeAssistantModelRecord(record = {}) {
  const id = String(record?.id || record?.name || record?.model || '').trim()
  if (!id) return null
  return {
    id,
    name: String(record?.name || record?.id || id).trim() || id
  }
}

function normalizeNexusApiConfigForAiAssistant(config = {}) {
  const source = sanitizeUserApiConfig(config)
  const apiKey = toSafeStoreText(source.apiKey)
  const apiKeySource = apiKey ? 'local' : ''

  return {
    apiKey,
    apiKeySource
  }
}

function requestSystemConfigSnapshot() {
  return requestSystemConfigSettings({})
}

function getResolvedNexusTarget(source = {}) {
  const metadata = getObjectField(source?.metadata)
  const installPayload = getObjectField(source?.meta?.installPayload || source?.installPayload)
  const item = getObjectField(source?.item || source)
  return {
    domainName: toSafeStoreText(
      metadata.domainName ||
        metadata.gameDomain ||
        metadata.sourceGameDomain ||
        installPayload.sourceGameDomain ||
        installPayload.domainName ||
        item.sourceGameSlug
    ),
    modId: toSafeStoreNumber(
      metadata.modId || metadata.mod_id || installPayload.modId || item.sourceModId,
      0
    ),
    fileId: toSafeStoreNumber(
      metadata.fileId || metadata.file_id || installPayload.fileId || item.sourceFileId,
      0
    )
  }
}

function isSameNexusTarget(entry = {}, resolvedItem = {}) {
  const entryTarget = getResolvedNexusTarget(entry)
  const resolvedTarget = getResolvedNexusTarget(resolvedItem)
  return (
    entryTarget.modId > 0 &&
    entryTarget.fileId > 0 &&
    resolvedTarget.modId === entryTarget.modId &&
    resolvedTarget.fileId === entryTarget.fileId &&
    (!entryTarget.domainName ||
      !resolvedTarget.domainName ||
      entryTarget.domainName === resolvedTarget.domainName)
  )
}

function patchNexusEntryArtifact(entry = {}, resolvedItem = {}) {
  const metadata = getObjectField(resolvedItem?.metadata)
  const downloadUrl = toSafeStoreText(resolvedItem?.downloadUrl || resolvedItem?.download_url)
  const localFile = getObjectField(resolvedItem?.localFile)
  const localFilePath = toSafeStoreText(
    resolvedItem?.localFilePath ||
      resolvedItem?.local_file_path ||
      localFile.path ||
      metadata.localPath ||
      metadata.filePath
  )
  const fileName = toSafeStoreText(metadata.fileName || metadata.file_name || localFile.name)
  const fileSize = toSafeStoreNumber(metadata.fileSize || metadata.file_size || localFile.size, 0)
  const item = getObjectField(entry.item)
  const meta = getObjectField(entry.meta)
  const installPayload = getObjectField(meta.installPayload)

  const nextItem = {
    ...item,
    download_url: downloadUrl || item.download_url || '',
    file_size: fileSize || item.file_size || 0
  }
  const nextInstallPayload = {
    ...installPayload,
    downloadUrl: downloadUrl || installPayload.downloadUrl || '',
    fileSize: fileSize || installPayload.fileSize || 0
  }
  const nextMeta = {
    ...meta,
    fileSize: fileSize || meta.fileSize || 0,
    installPayload: nextInstallPayload
  }

  if (localFilePath) {
    nextItem.filePath = localFilePath
    nextItem.file_path = localFilePath
    nextItem.finalFilePath = localFilePath
    nextMeta.filePath = localFilePath
    nextMeta.archivePath = localFilePath
    nextInstallPayload.filePath = localFilePath
    nextInstallPayload.archivePath = localFilePath
  }
  if (fileName) {
    nextMeta.fileName = fileName
    nextInstallPayload.fileName = fileName
  }

  return {
    ...entry,
    item: nextItem,
    meta: nextMeta
  }
}

function hasReadyNexusArtifact(entry = {}) {
  const item = getObjectField(entry.item)
  const meta = getObjectField(entry.meta)
  const installPayload = getObjectField(meta.installPayload)
  return Boolean(
    toSafeStoreText(item.download_url || installPayload.downloadUrl) ||
      toSafeStoreText(
        item.filePath ||
          item.file_path ||
          item.finalFilePath ||
          meta.filePath ||
          meta.archivePath ||
          installPayload.filePath ||
          installPayload.archivePath
      )
  )
}

export const useAiAssistantStore = defineStore(
  'aiAssistantStore',
  () => {
    const session = createAssistantSessionState()
    const {
      currentSessionId,
      currentSessionTitle,
      sessionHistory,
      messages,
      candidates,
      installPlan,
      deletedSessionIds
    } = session
    const nexusManualDownloadOpen = ref(false)
    const nexusManualDownloadItems = ref([])
    const nexusManualDownloadApiConfig = ref({})
    const nexusManualDownloadPlan = ref(null)
    const nexusManualDownloadPlanId = ref('')
    const runtimeStatus = ref({
      configured: false,
      providerType: '',
      model: '',
      reason: 'unknown'
    })
    const availableModels = ref([])
    const isLoadingModels = ref(false)
    const selectedModel = ref('')
    const selectedModelConfigBasis = ref('')
    const selectedMode = ref('')
    const isProcessing = ref(false)
    const processingPhase = ref('')
    // 当前这一轮智能体正在执行的步骤（工具调用开始/结束实时推送），结束后并入消息的工具记录。
    const liveToolSteps = ref([])
    const pendingResultCount = ref(0)
    // 候选卡片「安装」正在生成安装计划时记录候选标识，卡片据此显示加载态并防止重复生成。
    const planningCandidateKey = ref('')
    const currentExecutionId = ref('')
    const isCancelling = ref(false)
    const remoteExecution = ref(null)
    let activeConversation = null
    let streamingSequence = 0
    const assistantWindowState = ref(createAssistantWindowState())
    let streamingAssistantMessageId = ''
    let streamingExecutionId = ''

    const statusLabel = computed(() => {
      if (isProcessing.value) return uiText('ui.querying')
      return runtimeStatus.value.configured
        ? uiText('modelSettings.configured')
        : uiText('dialogs.vamCookie.notSet')
    })
    const statusTone = computed(() => {
      if (isProcessing.value) return 'processing'
      return runtimeStatus.value.configured ? 'ready' : 'warning'
    })
    const assistantWindowOpen = computed(() => assistantWindowState.value.open === true)
    const displayStatusLabel = computed(() =>
      assistantWindowOpen.value
        ? assistantWindowState.value.statusLabel || statusLabel.value
        : statusLabel.value
    )
    const displayStatusTone = computed(() =>
      assistantWindowOpen.value
        ? assistantWindowState.value.statusTone || statusTone.value
        : statusTone.value
    )
    const displayPendingResultCount = computed(() =>
      assistantWindowOpen.value
        ? assistantWindowState.value.pendingResultCount
        : pendingResultCount.value
    )
    const assistantModes = computed(() => AI_ASSISTANT_MODES)
    const hasConversationState = computed(
      () =>
        isProcessing.value ||
        Boolean(remoteExecution.value) ||
        messages.value.length > 0 ||
        sessionHistory.value.length > 0 ||
        candidates.value.length > 0 ||
        Boolean(installPlan.value)
    )
    const effectiveSelectedModel = computed(() =>
      String(selectedModel.value || runtimeStatus.value.model || '').trim()
    )
    const effectiveSelectedMode = computed(() =>
      normalizeAiAgentAuthorizationMode(selectedMode.value || runtimeStatus.value?.permissionMode)
    )

    const pageContext = useAssistantPageContext(session, {
      persistCurrentSession: () => sessions.persistCurrentSession(),
      persistAssistantState
    })
    const {
      currentContextSnapshot,
      contextTitle,
      setContextSnapshot,
      refreshInstallTaskSnapshot,
      scheduleInstallTaskSnapshotRefresh,
      refreshCurrentPageContext
    } = pageContext
    const tasks = useAssistantTasks(session, {
      effectiveSelectedMode,
      isProcessing,
      syncPendingResultCount,
      sendMessage,
      persistCurrentSession: () => sessions.persistCurrentSession(),
      appendOperationMessage: (id, message) => sessions.appendOperationMessage(id, message),
      refreshInstallTaskSnapshot: pageContext.refreshInstallTaskSnapshot
    })
    const {
      agentTasks,
      agentTaskLoading,
      agentTaskActionBusyTaskId,
      agentTaskSummary,
      refreshAgentTasks,
      openInstallTaskDetail,
      scheduleAgentTaskRefresh,
      applyAgentTaskUpdated,
      cancelAgentTask,
      retryAgentTask,
      rollbackAgentTask,
      requestPostRollbackRepairAction,
      analyzeAgentTaskLogs
    } = tasks
    const sessions = useAssistantSessions(session, {
      pageContext,
      tasks,
      model: { selectedModel, selectedModelConfigBasis, selectedMode, runtimeStatus },
      persistAssistantState,
      syncPendingResultCount,
      chatIsActive: () => Boolean(activeConversation),
      cancelSessionExecution(id) {
        if (activeConversation?.sessionId === id) void cancelCurrentExecution()
      }
    })
    const {
      createAssistantStoreSnapshot,
      publishAssistantStoreSnapshot,
      syncAssistantStoreSnapshot,
      applyAssistantStoreSnapshot,
      refreshAssistantStoreSnapshot,
      persistCurrentSession,
      startNewSession,
      loadSession,
      deleteSession,
      appendOperationMessage
    } = sessions
    const approvals = useAssistantApprovals(session, {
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
    })
    const {
      submittingPlan,
      appendManualInstallConfirmationMessage,
      submitInstallPlan,
      confirmAgentAction,
      cancelAgentConfirmation
    } = approvals

    function listen(channel, handler) {
      ipcRenderer.on(channel, handler)
      onScopeDispose(() => ipcRenderer.removeListener(channel, handler))
    }

    function syncPendingResultCount() {
      const pendingCandidates = Array.isArray(candidates.value) ? candidates.value.length : 0
      const pendingPlan = installPlan.value && installPlan.value.submitted !== true ? 1 : 0
      pendingResultCount.value = pendingCandidates + pendingPlan
    }

    function buildRecoverableChatContext() {
      return sanitizeIpcPayload(
        buildAiAgentRecoverableContext(currentContextSnapshot.value, {
          installPlan: installPlan.value,
          agentTasks: agentTasks.value,
          messages: messages.value,
          candidates: candidates.value
        }),
        {}
      )
    }

    async function refreshRuntimeStatus(options = {}) {
      try {
        const status = await ipcRenderer.invoke('ai-agent:status', {})
        runtimeStatus.value = sanitizeIpcPayload(status, runtimeStatus.value)
        remoteExecution.value = status?.activeExecution || null
        const runtimeMode = normalizeAiAgentAuthorizationMode(status?.permissionMode)
        if (runtimeMode && !selectedMode.value) {
          selectedMode.value = runtimeMode
        }
        const modelSelection = resolveAiAssistantModelSelection({
          selectedModel: selectedModel.value,
          selectedModelConfigBasis: selectedModelConfigBasis.value,
          configuredModel: runtimeStatus.value.model,
          forceConfiguredModel: options?.syncSelectedModel === true
        })
        selectedModel.value = modelSelection.selectedModel
        selectedModelConfigBasis.value = modelSelection.selectedModelConfigBasis
      } catch (error) {
        runtimeStatus.value = {
          configured: false,
          providerType: '',
          model: '',
          reason: String(error?.message || 'status_failed')
        }
      }
    }

    function setSelectedModel(model = '') {
      selectedModel.value = String(model || '').trim()
      selectedModelConfigBasis.value = String(runtimeStatus.value.model || '').trim()
    }

    function setSelectedMode(mode = '') {
      selectedMode.value = normalizeAiAgentAuthorizationMode(mode)
    }

    async function refreshAvailableModels(options = {}) {
      if (isLoadingModels.value) {
        return
      }
      isLoadingModels.value = true
      try {
        const response = await ipcRenderer.invoke('ai-agent:models', {})
        const payload = sanitizeIpcPayload(response, {})
        const models = Array.isArray(payload?.models) ? payload.models : []
        const modelMap = new Map()
        models
          .map((item) => normalizeAssistantModelRecord(item))
          .filter(Boolean)
          .forEach((item) => {
            if (!modelMap.has(item.id)) {
              modelMap.set(item.id, item)
            }
          })
        const configuredModel = String(runtimeStatus.value.model || '').trim()
        if (configuredModel && !modelMap.has(configuredModel)) {
          modelMap.set(configuredModel, {
            id: configuredModel,
            name: configuredModel
          })
        }
        availableModels.value = [...modelMap.values()].sort((left, right) =>
          left.id.localeCompare(right.id)
        )
        if (!selectedModel.value && configuredModel) {
          selectedModel.value = configuredModel
        }
      } catch (error) {
        if (options?.silent !== true) {
          messages.value.push(
            createMessage(
              'assistant',
              error?.message || uiMessage('assistantStatus.modelListFailed'),
              {
                type: 'warning'
              }
            )
          )
        }
      } finally {
        isLoadingModels.value = false
      }
    }

    listen('source-install-task:updated', () => {
      refreshInstallTaskSnapshot()
    })
    listen('source-install-task:item-updated', scheduleInstallTaskSnapshotRefresh)
    listen('source-install-task:artifact-updated', scheduleInstallTaskSnapshotRefresh)
    listen('agent-task:updated', (_event, payload = {}) => {
      applyAgentTaskUpdated(payload)
    })
    listen('agent-task:log', scheduleAgentTaskRefresh)
    listen(AI_AGENT_CHAT_DELTA_CHANNEL, (_event, payload = {}) => {
      if (payload.type === 'execution-state') {
        remoteExecution.value = payload.active || null
        if (!payload.active && !activeConversation) isCancelling.value = false
        return
      }
      applyAgentChatDelta(payload)
    })
    listen('ai-assistant-window:state-changed', (_event, payload = {}) => {
      applyAssistantWindowState(payload)
    })
    listen('ai-assistant-window:store-snapshot-updated', (_event, payload) =>
      sessions.receiveWindowSnapshot(payload)
    )
    listen('system-config:updated', (_event, payload = {}) => {
      if (payload?.scope && payload.scope !== 'ai-runtime') return
      refreshRuntimeStatus({ syncSelectedModel: true }).then(() => {
        publishAssistantStoreSnapshot({ allowEmpty: true })
        refreshAvailableModels({ silent: true })
      })
    })

    function applyAssistantWindowState(payload = {}) {
      assistantWindowState.value = createAssistantWindowState(sanitizeIpcPayload(payload, {}))
    }

    function publishAssistantWindowState() {
      ipcRenderer.send(
        'ai-assistant-window:update-state',
        sanitizeIpcPayload(
          {
            isProcessing: isProcessing.value,
            statusLabel: statusLabel.value,
            statusTone: statusTone.value,
            pendingResultCount: pendingResultCount.value,
            agentTaskSummary: agentTaskSummary.value,
            currentSessionTitle: currentSessionTitle.value
          },
          {}
        )
      )
    }

    function persistAssistantState() {
      try {
        const store = useAiAssistantStore()
        store?.$persist?.()
      } catch {
        // 持久化插件不可用时保留内存态，避免会话流程被打断。
      }
    }

    function startProcessing(phases = [uiMessage('ui.processingVariant5')]) {
      const phaseList = phases.filter(Boolean)
      isProcessing.value = true
      processingPhase.value = phaseList[0] || uiMessage('ui.processingVariant5')
    }

    function stopProcessing() {
      isProcessing.value = false
      processingPhase.value = ''
    }

    function clearInstallPlan() {
      installPlan.value = null
      nexusManualDownloadOpen.value = false
      nexusManualDownloadItems.value = []
      nexusManualDownloadPlan.value = null
      nexusManualDownloadPlanId.value = ''
      syncPendingResultCount()
      persistCurrentSession()
    }

    async function refreshNexusManualDownloadApiConfig() {
      const systemConfig = await requestSystemConfigSnapshot()
      try {
        const { applyEffectiveNexusApiConfig, normalizeNexusApiConfig } = await import(
          '@renderer/utils/nexus-api-config.js'
        )
        const effectiveConfig = await applyEffectiveNexusApiConfig(systemConfig)
        nexusManualDownloadApiConfig.value = normalizeNexusApiConfig(effectiveConfig?.nexusApi)
      } catch {
        nexusManualDownloadApiConfig.value = normalizeNexusApiConfigForAiAssistant(
          systemConfig?.nexusApi
        )
      }
      return nexusManualDownloadApiConfig.value
    }

    async function requestNexusManualDownload(plan = installPlan.value) {
      const targetPlan = sanitizeIpcPayload(plan || installPlan.value, null)
      const items = Array.isArray(targetPlan?.manualDownloadItems)
        ? targetPlan.manualDownloadItems.map((item) => sanitizeIpcPayload(item, {}))
        : []
      if (!targetPlan || !items.length || !targetPlan.sourceInstallTaskPayloadDraft) {
        messages.value.push(
          createMessage('assistant', uiMessage('assistantStatus.nexusFileMissing'), {
            type: 'warning'
          })
        )
        persistCurrentSession()
        return false
      }

      nexusManualDownloadPlan.value = targetPlan
      nexusManualDownloadPlanId.value = String(targetPlan.id || '').trim()
      nexusManualDownloadItems.value = items
      await refreshNexusManualDownloadApiConfig()
      nexusManualDownloadOpen.value = true
      return true
    }

    function closeNexusManualDownload() {
      nexusManualDownloadOpen.value = false
    }

    function cancelNexusManualDownload() {
      closeNexusManualDownload()
    }

    function applyNexusManualDownloadResolvedItem(resolvedItem = {}) {
      const targetItem = sanitizeIpcPayload(resolvedItem, null)
      const activePlan =
        installPlan.value &&
        (!nexusManualDownloadPlanId.value ||
          String(installPlan.value.id || '').trim() === nexusManualDownloadPlanId.value)
          ? installPlan.value
          : nexusManualDownloadPlan.value
      const draftPayload = sanitizeIpcPayload(
        activePlan?.sourceInstallTaskPayloadDraft || activePlan?.sourceInstallTaskPayload,
        null
      )
      if (!targetItem || !draftPayload || !Array.isArray(draftPayload.items)) {
        messages.value.push(
          createMessage('assistant', uiMessage('assistantStatus.nexusDraftExpired'), {
            type: 'warning'
          })
        )
        persistCurrentSession()
        return false
      }
      if (targetItem.canImport === false || toSafeStoreText(targetItem.status) === 'skipped') {
        messages.value.push(
          createMessage('assistant', uiMessage('assistantStatus.nexusFileSkipped'), {
            type: 'warning'
          })
        )
        persistCurrentSession()
        return false
      }

      const shouldPatchFirst = draftPayload.items.length === 1
      const nextItems = draftPayload.items.map((entry) =>
        shouldPatchFirst || isSameNexusTarget(entry, targetItem)
          ? patchNexusEntryArtifact(entry, targetItem)
          : entry
      )
      const nextPayload = {
        ...draftPayload,
        items: nextItems
      }
      const unresolvedManualItems = (
        Array.isArray(activePlan?.manualDownloadItems) ? activePlan.manualDownloadItems : []
      ).filter((item) => !isSameNexusTarget(item, targetItem))
      const allArtifactsReady = nextItems.every((entry) => hasReadyNexusArtifact(entry))
      const nextPlan = allArtifactsReady
        ? {
            ...activePlan,
            sourceInstallTaskPayload: nextPayload,
            sourceInstallTaskPayloadDraft: null,
            manualDownloadItems: [],
            canSubmit: true,
            canDecide: false,
            decisionState: 'ready',
            autoTaskPayloadResolved: true,
            missingDecisionData: [],
            primaryActionText: uiText('ui.addToInstallationTasks'),
            targetSummary: uiText('assistantStatus.downloadReady'),
            precheckText: uiText('assistantStatus.nexusFileReady'),
            riskLevel: 'info',
            riskText: uiText('assistantStatus.waitingFinalApproval')
          }
        : {
            ...activePlan,
            sourceInstallTaskPayloadDraft: nextPayload,
            manualDownloadItems: unresolvedManualItems,
            canSubmit: false,
            canDecide: false,
            decisionState: 'needs_nexus_download_authorization',
            primaryActionText: uiText('assistantStatus.authorizeLink')
          }

      installPlan.value = nextPlan
      nexusManualDownloadPlan.value = nextPlan
      nexusManualDownloadItems.value = allArtifactsReady ? [] : unresolvedManualItems
      if (allArtifactsReady) {
        closeNexusManualDownload()
        messages.value.push(
          createMessage('assistant', uiMessage('assistantStatus.nexusAuthorized'))
        )
        $message.success(uiMessage('ui.nexusDownloadFilesRetrieved'))
      }
      syncPendingResultCount()
      persistCurrentSession()
      return true
    }

    async function maybeAutoSubmitInstallPlan(message = '', options = {}) {
      const targetPlan = sanitizeIpcPayload(options?.plan || installPlan.value, null)
      if (
        !shouldAutoSubmitReadyInstallPlan({
          message,
          plan: targetPlan,
          autoSubmitEnabled: options?.autoSubmitEnabled === true
        })
      ) {
        return false
      }
      await submitInstallPlan({
        plan: targetPlan,
        autoTriggered: true
      })
      return true
    }

    function shouldSubmitSelectedCandidateInstallPlan(plan = null) {
      const targetPlan = sanitizeIpcPayload(plan, null)
      if (!targetPlan || typeof targetPlan !== 'object') {
        return false
      }
      if (targetPlan.submitted || targetPlan.canSubmit !== true) {
        return false
      }
      if (!targetPlan.sourceInstallTaskPayload) {
        return false
      }
      const riskLevel = String(targetPlan.riskLevel || '')
        .trim()
        .toLowerCase()
      return !riskLevel || ['info', 'ready', 'success'].includes(riskLevel)
    }

    async function submitSelectedCandidateInstallPlan(plan = null) {
      const targetPlan = sanitizeIpcPayload(plan || installPlan.value, null)
      if (!shouldSubmitSelectedCandidateInstallPlan(targetPlan)) {
        return false
      }
      return await submitInstallPlan({
        plan: targetPlan,
        autoTriggered: true
      })
    }

    function resetStreamingAssistantMessage() {
      streamingAssistantMessageId = ''
      streamingExecutionId = ''
      streamingSequence = 0
    }

    async function generateSessionTitleFromFirstMessage(
      userMessage = '',
      assistantMessage = '',
      sessionId = currentSessionId.value
    ) {
      const expectedSessionId = String(sessionId || '').trim()
      const content = String(userMessage || '').trim()
      if (
        !content ||
        !expectedSessionId ||
        expectedSessionId !== currentSessionId.value ||
        !isDefaultAiAgentSessionTitle(currentSessionTitle.value)
      ) {
        return false
      }

      try {
        const response = await invokeSafe(
          AI_AGENT_SESSION_TITLE_CHANNEL,
          {
            message: content,
            assistantMessage,
            model: effectiveSelectedModel.value
          },
          {}
        )
        if (expectedSessionId !== currentSessionId.value) {
          return false
        }
        const title = normalizeAiAgentSessionTitle(response?.title, '')
        if (!title) {
          return false
        }
        currentSessionTitle.value = title
        persistCurrentSession()
        return true
      } catch {
        return false
      }
    }

    function applyAgentChatDelta(payload = {}) {
      if (!activeConversation) return
      if (activeConversation && payload.executionId !== activeConversation.executionId) return
      if (payload.type === 'phase') {
        if (activeConversation && !isCancelling.value)
          processingPhase.value = payload.phase || uiMessage('ui.processingVariant5')
        return
      }
      if (payload.type === 'step') {
        const step = sanitizeIpcPayload(payload.step, null)
        if (!step?.id) return
        const steps = liveToolSteps.value.filter((item) => item.id !== step.id)
        const index = liveToolSteps.value.findIndex((item) => item.id === step.id)
        if (index >= 0) steps.splice(index, 0, step)
        else steps.push(step)
        liveToolSteps.value = steps.slice(-24)
        return
      }
      const run = activeConversation
      if (run && deletedSessionIds.value.includes(run.sessionId)) return
      const result = applyAiAgentStreamingDelta(
        {
          messages: run?.messages || messages.value,
          streamingAssistantMessageId,
          streamingExecutionId,
          streamingSequence
        },
        payload,
        {
          currentExecutionId: currentExecutionId.value,
          currentSessionId: run?.sessionId || currentSessionId.value
        },
        {
          createId,
          createMessage
        }
      )
      if (run) run.messages = result.messages
      if (!run || currentSessionId.value === run.sessionId) messages.value = result.messages
      streamingAssistantMessageId = result.streamingAssistantMessageId || ''
      streamingExecutionId = result.streamingExecutionId || ''
      streamingSequence = result.streamingSequence || 0
    }

    function appendOrFinalizeAssistantMessage(content = '', extra = {}) {
      const result = finalizeAiAgentStreamingAssistantMessage(
        {
          messages: messages.value,
          streamingAssistantMessageId,
          streamingExecutionId
        },
        content,
        extra,
        {
          createMessage
        }
      )
      if (!result.changed) return
      messages.value = result.messages
      streamingAssistantMessageId = result.streamingAssistantMessageId || ''
      streamingExecutionId = result.streamingExecutionId || ''
    }

    function saveConversationResult(run, response) {
      if (deletedSessionIds.value.includes(run.sessionId)) return
      const visible = currentSessionId.value === run.sessionId
      const stored = sessionHistory.value.find((session) => session.id === run.sessionId)
      const outcome = resolveAiAgentOutcome(response)
      const finalized = finalizeAiAgentStreamingAssistantMessage(
        {
          messages: visible ? messages.value : run.messages,
          streamingAssistantMessageId,
          streamingExecutionId: run.executionId
        },
        response.assistantMessage || response.error?.message || '',
        {
          id: `reply-${run.executionId}`,
          executionId: run.executionId,
          sessionId: run.sessionId,
          type:
            outcome === 'failed'
              ? 'error'
              : ['partial', 'cancelled'].includes(outcome)
                ? 'warning'
                : 'text',
          outcome,
          error: response.error,
          stopReason: response.stopReason,
          canRetry: response.canRetry === true,
          toolCalls: response.toolCalls || [],
          confirmations: response.confirmations || []
        },
        { createMessage }
      )
      const session = {
        ...stored,
        id: run.sessionId,
        title: stored?.title || run.title,
        context: run.context,
        messages: finalized.messages,
        candidates: response.candidates || [],
        installPlan: response.installPlan || null,
        updatedAt: Date.now()
      }
      sessionHistory.value = [
        session,
        ...sessionHistory.value.filter((item) => item.id !== run.sessionId)
      ].slice(0, 20)
      if (visible) {
        messages.value = session.messages
        candidates.value = session.candidates
        installPlan.value = session.installPlan
        syncPendingResultCount()
      }
      run.messages = session.messages
      persistAssistantState()
      publishAssistantStoreSnapshot()
    }

    async function sendMessage(text = '', options = {}) {
      const content = String(text || '').trim()
      if (!content || isProcessing.value || activeConversation || remoteExecution.value)
        return { accepted: false }
      const run = {
        executionId: createId('exec'),
        sessionId: currentSessionId.value,
        title: currentSessionTitle.value,
        context: sanitizeIpcPayload(currentContextSnapshot.value, {}),
        messages: messages.value,
        sent: false,
        cancelRequested: false
      }
      activeConversation = run
      currentExecutionId.value = run.executionId
      isCancelling.value = false
      startProcessing([uiMessage('assistantStatus.preparing')])
      let accepted = false
      let shouldGenerateSessionTitle = false
      let assistantMessageForTitle = ''
      try {
        if (!options.retryOfExecutionId)
          await refreshCurrentPageContext({ reason: 'send-message', silent: true, persist: false })
        if (
          run.cancelRequested ||
          currentSessionId.value !== run.sessionId ||
          deletedSessionIds.value.includes(run.sessionId)
        )
          return { accepted: false }
        run.context = sanitizeIpcPayload(currentContextSnapshot.value, {})
        shouldGenerateSessionTitle =
          !messages.value.some((message) => message.role === 'user') &&
          isDefaultAiAgentSessionTitle(currentSessionTitle.value)
        const conversationHistory = buildAiAgentConversationHistory(messages.value)
        const recoverableContext = buildRecoverableChatContext()
        const continuationId = String(options.continuation?.confirmationId || '').trim()
        // 自动续跑的提示只给智能体看，对话里不出现一条用户没说过的话。
        const userMessage = createMessage('user', content, {
          executionId: run.executionId,
          ...(continuationId ? { type: 'continuation' } : {})
        })
        run.userMessageId = userMessage.id
        messages.value.push(userMessage)
        run.messages = messages.value
        accepted = true
        liveToolSteps.value = []
        options.onAccepted?.()
        persistCurrentSession()

        // 用户输入的每句话都交给智能体判断：是否安装、装哪一个、是否继续，由它结合上下文与工具结果决定。
        // 候选卡、计划卡上的按钮仍直接执行对应操作。
        await syncAssistantStoreSnapshot()
        if (run.cancelRequested || deletedSessionIds.value.includes(run.sessionId))
          return { accepted: true }
        if (currentSessionId.value === run.sessionId) {
          candidates.value = []
          installPlan.value = null
        }
        resetStreamingAssistantMessage()
        processingPhase.value = uiMessage('assistantStatus.generatingReply')
        run.sent = true
        const response = sanitizeIpcPayload(
          await invokeAiAgentChat(
            sanitizeIpcPayload(
              {
                message: content,
                executionId: run.executionId,
                sessionId: run.sessionId,
                userMessageId: run.userMessageId,
                createdAt: userMessage.createdAt,
                context: recoverableContext,
                history: conversationHistory,
                useContext: true,
                model: effectiveSelectedModel.value,
                mode: options.diagnosisJobId
                  ? AI_AGENT_AUTHORIZATION_MODES.SAFE
                  : effectiveSelectedMode.value,
                ...(options.diagnosisJobId ? { diagnosisJobId: options.diagnosisJobId } : {}),
                stream: true,
                retryOfExecutionId: options.retryOfExecutionId,
                ...(continuationId ? { continuation: { confirmationId: continuationId } } : {})
              },
              {}
            )
          ),
          {}
        )
        if (activeConversation !== run) return { accepted: true }
        if (response.accepted === false) {
          accepted = false
          const remove = (list) => list.filter((message) => message.id !== run.userMessageId)
          if (currentSessionId.value === run.sessionId) messages.value = remove(messages.value)
          run.messages = remove(run.messages)
          sessionHistory.value = sessionHistory.value.map((session) =>
            session.id === run.sessionId
              ? { ...session, messages: remove(session.messages) }
              : session
          )
          $message.warning(
            response.assistantMessage || uiText('ui.theRequestHasNotStartedTryAgainLater')
          )
          return { accepted: false }
        }
        assistantMessageForTitle = response.assistantMessage || ''
        saveConversationResult(run, response)
        if (currentSessionId.value === run.sessionId && !run.cancelRequested) {
          await refreshAgentTasks({ silent: true })
        }
        return { accepted: true }
      } catch (error) {
        if (accepted && activeConversation === run) {
          console.warn(
            '[AI Assistant] 会话请求异常',
            JSON.stringify(
              sanitizeForModel({ name: error?.name, code: error?.code, message: error?.message })
            )
          )
          const failure = classifyAiAgentError(error)
          saveConversationResult(run, {
            success: false,
            error: failure,
            assistantMessage: failure.message,
            outcome: run.cancelRequested ? 'cancelled' : 'failed'
          })
        } else $message.warning(uiMessage('ui.theRequestHasNotStartedPleaseTryAgain'))
        return { accepted }
      } finally {
        if (activeConversation === run) {
          if (accepted && run.cancelRequested && !run.sent && !run.actionStarted)
            saveConversationResult(run, {
              success: false,
              outcome: 'cancelled',
              assistantMessage: uiText('assistantStatus.stopped')
            })
          activeConversation = null
          currentExecutionId.value = ''
          isCancelling.value = false
          liveToolSteps.value = []
          stopProcessing()
          resetStreamingAssistantMessage()
          if (shouldGenerateSessionTitle && !deletedSessionIds.value.includes(run.sessionId))
            await generateSessionTitleFromFirstMessage(
              content,
              assistantMessageForTitle,
              run.sessionId
            )
          persistCurrentSession()
          try {
            await syncAssistantStoreSnapshot()
          } catch {
            $message.warning(uiMessage('ui.theConversationHasNotSyncedYetItIsRetainedIn'))
          }
        }
      }
    }

    async function retryMessage(message = {}) {
      if (!message.canRetry || message.sessionId !== currentSessionId.value) return false
      return sendMessage(uiText('assistantStatus.retryPrevious'), {
        retryOfExecutionId: message.executionId
      })
    }

    async function openAiSettings(error = {}) {
      await invokeSafe('ai-assistant-window:open-settings', { section: error?.settingsTarget }, {})
    }

    async function createInstallPlan(candidate = {}, options = {}) {
      const operationSessionId = currentSessionId.value
      startProcessing([
        uiMessage('assistantStatus.preparingDecision'),
        uiMessage('assistantStatus.checkingSource'),
        uiMessage('assistantStatus.preparingPreflight')
      ])
      const autoSubmitWhenReady = options?.autoSubmitWhenReady === true
      const directSubmitWhenReady = options?.directSubmitWhenReady === true
      const installIntentMessage = String(options?.installIntentMessage || '').trim()

      try {
        const payload = sanitizeIpcPayload(
          {
            candidate,
            sessionId: currentSessionId.value,
            context: currentContextSnapshot.value
          },
          {}
        )
        const response = await ipcRenderer.invoke('ai-agent:create-install-plan', payload)
        if (
          currentSessionId.value !== operationSessionId ||
          deletedSessionIds.value.includes(operationSessionId)
        )
          return false
        const plan = sanitizeIpcPayload(response?.plan || response, null)
        installPlan.value = plan
        if (plan) {
          if (directSubmitWhenReady && (await submitSelectedCandidateInstallPlan(plan))) {
            return true
          }
          const manualConfirmationRequired = shouldRequestManualInstallConfirmation({
            message: installIntentMessage,
            plan
          })
          syncPendingResultCount()
          // 决策结果与模组名都由下方安装计划行动条直接呈现，这里不再追加重复的状态文本；
          // 仅在“需用户确认”或“仍在补齐数据”这类需要额外说明的场景下保留一句轻量提示。
          if (manualConfirmationRequired) {
            appendOperationMessage(
              operationSessionId,
              createMessage('assistant', uiMessage('assistantStatus.planReady'))
            )
          } else if (plan.decisionState === 'needs_nexus_download_authorization') {
            appendOperationMessage(
              operationSessionId,
              createMessage('assistant', uiMessage('assistantStatus.authorizeOnNexus'))
            )
          } else if (plan.canSubmit === false) {
            appendOperationMessage(
              operationSessionId,
              createMessage('assistant', uiMessage('assistantStatus.collectingData'))
            )
          }
          if (shouldAutoContinueInstallDecision(plan)) {
            stopProcessing()
            await continueInstallDecision(plan, {
              autoTriggered: true,
              autoSubmitWhenReady,
              directSubmitWhenReady,
              installIntentMessage
            })
            return true
          }
          if (manualConfirmationRequired) {
            return false
          }
          if (
            autoSubmitWhenReady &&
            (await maybeAutoSubmitInstallPlan(installIntentMessage, {
              plan
            }))
          ) {
            return true
          }
        }
        return false
      } catch (error) {
        appendOperationMessage(
          operationSessionId,
          createMessage(
            'assistant',
            uiText('ui.couldNotCreateInstallationPlanValue', {
              value1: String(error?.message || uiText('tools.unknownError'))
            }),
            {
              type: 'error'
            }
          )
        )
        return false
      } finally {
        stopProcessing()
        persistCurrentSession()
      }
    }

    function resolveCandidateKey(candidate = {}) {
      return String(candidate?.id || candidate?.modId || candidate?.name || '').trim()
    }

    async function installCandidate(candidate = {}) {
      if (planningCandidateKey.value) return false
      planningCandidateKey.value = resolveCandidateKey(candidate) || 'candidate'
      try {
        return await createInstallPlan(candidate, {
          autoTriggered: true,
          autoSubmitWhenReady: true,
          directSubmitWhenReady: true,
          installIntentMessage: '安装'
        })
      } finally {
        planningCandidateKey.value = ''
      }
    }

    async function continueInstallDecision(plan = installPlan.value, options = {}) {
      const operationSessionId = currentSessionId.value
      const targetPlan = sanitizeIpcPayload(plan, null)
      const autoTriggered = options?.autoTriggered === true
      const autoAttempt = Math.max(0, Number(options?.autoAttempt || 0))
      const autoSubmitWhenReady = options?.autoSubmitWhenReady === true
      const directSubmitWhenReady = options?.directSubmitWhenReady === true
      const installIntentMessage = String(options?.installIntentMessage || '').trim()
      if (!targetPlan || isProcessing.value) return

      const candidate = targetPlan.candidateIdentity ||
        candidates.value.find(
          (item) => item.source === targetPlan.source && item.name === targetPlan.modName
        ) || { source: targetPlan.source, name: targetPlan.modName, version: targetPlan.version }
      // 已保存的旧计划也走当前简短协议，不重放数千字的旧上下文。
      const prompt = buildInstallDecisionPrompt(candidate, currentContextSnapshot.value, targetPlan)

      if (!autoTriggered) {
        appendOperationMessage(
          operationSessionId,
          createMessage(
            'user',
            uiText('ui.continueWithAIDecisionValue', {
              value1: targetPlan.modName || uiText('ui.modAwaitingConfirmation')
            })
          )
        )
      }
      startProcessing(
        autoTriggered
          ? [
              uiText('assistantStatus.continuingAutomatically'),
              uiText('assistantStatus.readingSource'),
              uiText('assistantStatus.checkingTask')
            ]
          : [
              uiText('assistantStatus.continuingDecision'),
              uiText('assistantStatus.readingSource'),
              uiText('assistantStatus.checkingTask')
            ]
      )

      try {
        currentExecutionId.value = createId('exec')
        resetStreamingAssistantMessage()
        const recoverableContext = sanitizeIpcPayload(
          buildAiAgentRecoverableContext(currentContextSnapshot.value, {
            installPlan: targetPlan,
            agentTasks: agentTasks.value,
            messages: messages.value,
            candidates: candidates.value
          }),
          {}
        )
        const response = await invokeAiAgentChat(
          sanitizeIpcPayload(
            {
              message: prompt,
              executionId: currentExecutionId.value,
              sessionId: currentSessionId.value,
              context: recoverableContext,
              history: buildAiAgentConversationHistory(messages.value),
              useContext: true,
              model: effectiveSelectedModel.value,
              stream: true
            },
            {}
          )
        )
        if (
          currentSessionId.value !== operationSessionId ||
          deletedSessionIds.value.includes(operationSessionId)
        )
          return false
        const normalizedResponse = sanitizeIpcPayload(response, {})
        if (normalizedResponse.assistantMessage) {
          appendOrFinalizeAssistantMessage(normalizedResponse.assistantMessage, {
            error: normalizedResponse.error,
            outcome: normalizedResponse.outcome,
            stopReason: normalizedResponse.stopReason,
            toolCalls: Array.isArray(normalizedResponse.toolCalls)
              ? normalizedResponse.toolCalls
              : [],
            confirmations: Array.isArray(normalizedResponse.confirmations)
              ? normalizedResponse.confirmations
              : []
          })
        }
        if (Array.isArray(normalizedResponse.candidates) && normalizedResponse.candidates.length) {
          candidates.value = normalizedResponse.candidates
        }
        if (normalizedResponse.installPlan) {
          installPlan.value = normalizedResponse.installPlan
        }
        if (normalizedResponse.stopReason === 'context_budget') {
          // 给出明确的设置恢复入口；不自动重复同一份超预算请求。
          installPlan.value = null
          syncPendingResultCount()
          return
        }
        await refreshAgentTasks({ silent: true })
        syncPendingResultCount()
        if (
          autoTriggered &&
          shouldRetryAutoInstallDecision({
            previousPlan: targetPlan,
            currentPlan: installPlan.value,
            attempt: autoAttempt,
            maxAttempts: AUTO_INSTALL_DECISION_MAX_ATTEMPTS
          })
        ) {
          stopProcessing()
          await continueInstallDecision(installPlan.value, {
            autoTriggered: true,
            autoAttempt: autoAttempt + 1,
            autoSubmitWhenReady,
            directSubmitWhenReady,
            installIntentMessage
          })
          return
        }
        if (
          autoTriggered &&
          directSubmitWhenReady &&
          (await submitSelectedCandidateInstallPlan(installPlan.value))
        ) {
          return
        }
        if (
          autoTriggered &&
          shouldRequestManualInstallConfirmation({
            message: installIntentMessage,
            plan: installPlan.value
          })
        ) {
          appendManualInstallConfirmationMessage(installPlan.value)
          return
        }
        if (
          autoTriggered &&
          autoSubmitWhenReady &&
          (await maybeAutoSubmitInstallPlan(installIntentMessage, {
            plan: installPlan.value
          }))
        ) {
          return
        }
      } catch (error) {
        appendOrFinalizeAssistantMessage(
          uiText('ui.aIDecisionCannotContinueValue', {
            value1: String(error?.message || uiText('tools.unknownError'))
          }),
          { type: 'error' }
        )
      } finally {
        stopProcessing()
        persistCurrentSession()
      }
    }

    async function loadCandidateDetail(candidate = {}) {
      const operationSessionId = currentSessionId.value
      if (!candidate || isProcessing.value) return

      startProcessing([
        uiMessage('assistantStatus.readingMod'),
        uiMessage('assistantStatus.readingDependencies')
      ])
      try {
        const response = await invokeSafe(
          'mod-source:detail',
          {
            ...candidate,
            context: currentContextSnapshot.value
          },
          {}
        )
        if (
          currentSessionId.value !== operationSessionId ||
          deletedSessionIds.value.includes(operationSessionId)
        )
          return false
        const result = sanitizeIpcPayload(response, {})
        if (!result.success || !result.record) {
          appendOperationMessage(
            operationSessionId,
            createMessage(
              'assistant',
              result.message || uiMessage('assistantStatus.modUnavailable'),
              {
                type: 'warning'
              }
            )
          )
          return
        }

        const record = result.record
        candidates.value = candidates.value.map((item) =>
          item.id === candidate.id || item.modId === candidate.modId
            ? {
                ...item,
                ...record,
                detailLoaded: true
              }
            : item
        )
      } catch (error) {
        appendOperationMessage(
          operationSessionId,
          createMessage(
            'assistant',
            uiText('ui.couldNotReadDetailsValue', {
              value1: String(error?.message || uiText('tools.unknownError'))
            }),
            {
              type: 'error'
            }
          )
        )
      } finally {
        stopProcessing()
        persistCurrentSession()
      }
    }

    async function cancelCurrentExecution() {
      const run = activeConversation
      if (run?.actionStarted) return
      const targetExecutionId =
        run?.executionId || remoteExecution.value?.executionId || currentExecutionId.value
      if (!targetExecutionId || isCancelling.value) return
      isCancelling.value = true
      if (run) run.cancelRequested = true
      processingPhase.value = uiMessage('ui.stopping')
      if (run && !run.sent) return
      try {
        const result = await invokeSafe('ai-agent:cancel', { executionId: targetExecutionId }, {})
        if (result?.success === false)
          throw new Error(result.message || uiText('ui.theStopRequestWasNotAccepted'))
        // The chat promise/final execution event owns the transition to stopped.
      } catch {
        processingPhase.value = uiMessage('assistantStatus.stopUnconfirmed')
        isCancelling.value = false
        if (run) run.cancelRequested = false
      }
    }

    return {
      currentExecutionId,
      isCancelling,
      canCancelExecution: computed(() =>
        Boolean(currentExecutionId.value || remoteExecution.value?.executionId)
      ),
      deletedSessionIds,
      retryMessage,
      openAiSettings,
      currentContextSnapshot,
      currentSessionId,
      currentSessionTitle,
      sessionHistory,
      messages,
      candidates,
      installPlan,
      nexusManualDownloadOpen,
      nexusManualDownloadItems,
      nexusManualDownloadApiConfig,
      runtimeStatus,
      availableModels,
      isLoadingModels,
      selectedModel,
      selectedModelConfigBasis,
      selectedMode,
      isProcessing: computed(() => isProcessing.value || Boolean(remoteExecution.value)),
      processingPhase: computed(
        () =>
          resolveUiMessage(processingPhase.value) ||
          (remoteExecution.value?.cancelRequested
            ? uiText('ui.stopping')
            : remoteExecution.value
              ? uiText('assistantStatus.otherWindowBusy')
              : '')
      ),
      liveToolSteps,
      pendingResultCount,
      submittingPlan,
      agentTasks,
      agentTaskLoading,
      agentTaskActionBusyTaskId,
      planningCandidateKey,
      assistantWindowState,
      assistantWindowOpen,
      agentTaskSummary,
      assistantModes,
      hasConversationState,
      effectiveSelectedModel,
      effectiveSelectedMode,
      statusLabel,
      statusTone,
      displayStatusLabel,
      displayStatusTone,
      displayPendingResultCount,
      contextTitle,
      setContextSnapshot,
      refreshRuntimeStatus,
      refreshAvailableModels,
      refreshCurrentPageContext,
      setSelectedModel,
      setSelectedMode,
      refreshInstallTaskSnapshot,
      refreshAgentTasks,
      openInstallTaskDetail,
      cancelAgentTask,
      retryAgentTask,
      rollbackAgentTask,
      requestPostRollbackRepairAction,
      analyzeAgentTaskLogs,
      applyAssistantWindowState,
      publishAssistantWindowState,
      createAssistantStoreSnapshot,
      publishAssistantStoreSnapshot,
      syncAssistantStoreSnapshot,
      applyAssistantStoreSnapshot,
      refreshAssistantStoreSnapshot,
      persistCurrentSession,
      startNewSession,
      loadSession,
      deleteSession,
      clearInstallPlan,
      sendMessage,
      createInstallPlan,
      installCandidate,
      loadCandidateDetail,
      submitInstallPlan,
      requestNexusManualDownload,
      applyNexusManualDownloadResolvedItem,
      closeNexusManualDownload,
      cancelNexusManualDownload,
      continueInstallDecision,
      confirmAgentAction,
      cancelAgentConfirmation,
      cancelCurrentExecution
    }
  },
  {
    // 仅持久化会话数据；执行态（isProcessing/executionId）与运行时状态不持久化
    persist: createAiAssistantPersistOptions()
  }
)
