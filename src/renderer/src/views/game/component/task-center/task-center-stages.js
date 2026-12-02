// 任务阶段与列表主操作：纯前端推导，不读写主进程。
// 阶段只分三段：准备（预检、排队、等依赖）/ 下载（授权、下载）/ 安装（解析、预案、部署、校验）。
// 解析、预案、部署、校验在主进程里没有各自的耗时进度，细分步骤写在状态文字和日志里，不单独占阶段点。
// 规则见 Vertex 项目文档《任务中心安装流程阶段评估》。
import { WORKSHOP_COMPONENT_REQUIRED } from '../../../../../../shared/i18n/workshop-component-messages.js'

export const TASK_STAGE_KEYS = Object.freeze(['prepare', 'download', 'install'])

const PREPARE = 0
const DOWNLOAD = 1
const INSTALL = 2
const FINISHED_STAGE = TASK_STAGE_KEYS.length

const ITEM_STATE_STAGE = Object.freeze({
  created: PREPARE,
  precheck_blocked: PREPARE,
  waiting_dependency: PREPARE,
  waiting_authorization: DOWNLOAD,
  authenticating: DOWNLOAD,
  waiting_artifact: DOWNLOAD,
  downloading: DOWNLOAD,
  downloaded: DOWNLOAD,
  inspecting_archive: INSTALL,
  previewing: INSTALL,
  waiting_install: INSTALL,
  deploying: INSTALL,
  // 旧版本写过的过渡状态
  prechecking: PREPARE,
  installing: INSTALL,
  recording: INSTALL,
  health_checking: INSTALL,
  installed: FINISHED_STAGE,
  file_ready: FINISHED_STAGE,
  skipped_installed: FINISHED_STAGE,
  skipped: FINISHED_STAGE,
  completed: FINISHED_STAGE
})

// 没有任务项详情（列表行）时按任务状态推导。waiting 可能是等依赖、等下载或等部署，推不出来，不列。
const JOB_STATE_STAGE = Object.freeze({
  created: PREPARE,
  prechecking: PREPARE,
  precheck_blocked: PREPARE,
  queued: PREPARE,
  resolving: PREPARE,
  waiting_user_action: DOWNLOAD,
  downloading: DOWNLOAD,
  downloaded: DOWNLOAD,
  previewing: INSTALL,
  installing: INSTALL,
  health_checking: INSTALL,
  completed: FINISHED_STAGE,
  completed_with_warning: FINISHED_STAGE
})

const FAILURE_STAGE_INDEX = Object.freeze({
  dependency_failed: PREPARE,
  download_failed: DOWNLOAD,
  archive_inspect_failed: INSTALL,
  rule_compile_failed: INSTALL,
  rule_missed: INSTALL,
  unsupported_package: INSTALL,
  target_invalid: INSTALL,
  path_unsafe: INSTALL,
  dependency_missing: INSTALL,
  conflict_detected: INSTALL,
  deploy_failed: INSTALL,
  record_failed: INSTALL,
  health_check_failed: INSTALL
})

// 失败任务的状态胶囊按出错环节细分（比阶段条更细），完整原因放在胶囊提示和详情里。
const FAILURE_STATE_KEYS = Object.freeze({
  dependency_failed: 'failed_dependency',
  download_failed: 'failed_download',
  archive_inspect_failed: 'failed_inspect',
  rule_compile_failed: 'failed_plan',
  rule_missed: 'failed_plan',
  unsupported_package: 'failed_plan',
  target_invalid: 'failed_plan',
  path_unsafe: 'failed_plan',
  dependency_missing: 'failed_plan',
  conflict_detected: 'failed_plan',
  deploy_failed: 'failed_deploy',
  record_failed: 'failed_deploy',
  health_check_failed: 'failed_verify'
})

const RULE_FAILURE_STAGES = new Set(['rule_missed', 'rule_compile_failed', 'unsupported_package'])
const SELECTION_REQUIRED = 'selection_required'
const HEALTH_CHECK_FAILED = 'health_check_failed'
// 列表行用：任务处于安装阶段时，主进程没有可信的百分比，显示不确定进度。
const INSTALL_PHASE_JOB_STATES = new Set(['previewing', 'installing', 'health_checking'])
const INSTALL_PHASE_ITEM_STATES = new Set([
  'inspecting_archive',
  'previewing',
  'deploying',
  'installing',
  'recording',
  'health_checking'
])

function text(value = '') {
  return String(value ?? '').trim()
}

function taskFailureStage(task = {}) {
  return text(task.failureStage || task.raw?.failure_stage || task.raw?.failureStage)
}

/** 安装包要用户选组件的任务项：停在 precheck_blocked，元数据带 selectionRequest。 */
export function isSelectionPendingItem(item = {}) {
  return (
    text(item?.state) === 'precheck_blocked' &&
    Boolean(item?.metadata?.selectionRequest || text(item?.failure_stage) === SELECTION_REQUIRED)
  )
}

export function getPendingComponentItems(detail = {}) {
  return (Array.isArray(detail?.items) ? detail.items : []).filter(
    (item) => item?.metadata?.selectionRequest
  )
}

/** 任务是否在等用户选组件。列表行没有任务项，靠主进程写在任务上的阶段标记判断。 */
export function isSelectionPendingTask(task = {}, detail = {}) {
  if (task?.kind === 'legacy') return false
  if (getPendingComponentItems(detail).length) return true
  return text(task?.state) === 'precheck_blocked' && taskFailureStage(task) === SELECTION_REQUIRED
}

function isDownloadOnly(items = []) {
  return (
    items.length > 0 &&
    items.every(
      (item) => text(item?.state) === 'file_ready' || item?.metadata?.purpose === 'download_only'
    )
  )
}

function itemStageIndex(item = {}) {
  if (isSelectionPendingItem(item)) return INSTALL
  return ITEM_STATE_STAGE[text(item?.state)]
}

// 取消的任务：只有任务项状态能说明停在哪个阶段；推不出来时返回 -1，不猜。
function resolveCancelledIndex(items = []) {
  const unfinished = items
    .map(itemStageIndex)
    .filter((index) => Number.isInteger(index) && index < FINISHED_STAGE)
  return unfinished.length ? Math.min(...unfinished) : -1
}

function resolveCurrentIndex(task = {}, items = []) {
  const failureStage = taskFailureStage(task)
  if (task.stateGroup === 'failed' && failureStage in FAILURE_STAGE_INDEX) {
    return FAILURE_STAGE_INDEX[failureStage]
  }
  const itemIndexes = items.map(itemStageIndex).filter((index) => Number.isInteger(index))
  const unfinished = itemIndexes.filter((index) => index < FINISHED_STAGE)
  if (unfinished.length) return Math.min(...unfinished)
  if (isSelectionPendingTask(task)) return INSTALL
  const jobIndex = JOB_STATE_STAGE[text(task.state)]
  if (Number.isInteger(jobIndex)) return jobIndex
  if (itemIndexes.length) return Math.min(...itemIndexes)
  return PREPARE
}

/**
 * 返回 [{ key, status }]，status 为 done / current / waiting / error / stopped / todo。
 * stopped：任务在这个阶段被取消。只下载不安装的任务只返回前两个阶段。
 */
export function deriveTaskStages(task = {}, detail = {}) {
  const items = Array.isArray(detail?.items) ? detail.items : []
  const downloadOnly = isDownloadOnly(items)
  const keys = downloadOnly ? TASK_STAGE_KEYS.slice(0, 2) : TASK_STAGE_KEYS
  if (task.kind === 'legacy') return keys.map((key) => ({ key, status: 'todo' }))

  const group = text(task.stateGroup)
  if (group === 'completed') {
    return keys.map((key) => ({ key, status: 'done' }))
  }

  if (group === 'cancelled') {
    const stoppedIndex = Math.min(resolveCancelledIndex(items), keys.length - 1)
    return keys.map((key, index) => ({
      key,
      status: index < stoppedIndex ? 'done' : index === stoppedIndex ? 'stopped' : 'todo'
    }))
  }

  const currentIndex = Math.min(resolveCurrentIndex(task, items), keys.length - 1)
  const currentStatus = group === 'failed' ? 'error' : group === 'attention' ? 'waiting' : 'current'
  return keys.map((key, index) => ({
    key,
    status: index < currentIndex ? 'done' : index === currentIndex ? currentStatus : 'todo'
  }))
}

/** 任务正在安装阶段（解析、预案、部署、校验）：这几步没有可信的百分比，进度条显示为进行中。 */
export function isInstallPhaseTask(task = {}) {
  return text(task.stateGroup) === 'active' && INSTALL_PHASE_JOB_STATES.has(text(task.state))
}

export function isInstallPhaseItem(item = {}) {
  return INSTALL_PHASE_ITEM_STATES.has(text(item?.state))
}

/**
 * 列表行的唯一主操作。
 * select / handle 表示打开详情处理；recheck 实际调用 retry（校验失败时重试只会重新校验）。
 */
export function resolveTaskRowAction(task = {}) {
  const actions = Array.isArray(task.actions) ? task.actions : []
  if (task.kind === 'source' && isSelectionPendingTask(task)) return 'select'
  if (task.kind === 'source' && RULE_FAILURE_STAGES.has(taskFailureStage(task))) return 'handle'
  const control = ['authorize', 'legacy_open', 'resume', 'retry'].find((action) =>
    actions.includes(action)
  )
  if (control) return resolveActionLabelKey(control, task)
  if (task.stateGroup === 'attention' || task.stateGroup === 'failed') return 'handle'
  return ''
}

/** 操作按钮的文案键：校验失败时「重试」写成「重新校验」。 */
export function resolveActionLabelKey(action = '', task = {}) {
  if (action === 'retry' && taskFailureStage(task) === WORKSHOP_COMPONENT_REQUIRED) return 'prepare_workshop'
  if (action === 'retry' && taskFailureStage(task) === HEALTH_CHECK_FAILED) return 'recheck'
  return action
}

/** 列表和详情使用的状态文案键：等待授权、选择组件、失败环节等按详情细分。 */
export function resolveTaskStateKey(task = {}, detail = {}) {
  if (task.kind === 'legacy') return 'legacy'
  if (taskFailureStage(task) === WORKSHOP_COMPONENT_REQUIRED) return WORKSHOP_COMPONENT_REQUIRED
  if (isSelectionPendingTask(task, detail)) return 'selecting'
  const state = text(task.stateKey || task.state)
  if (state === 'failed') {
    const stageKey = FAILURE_STATE_KEYS[taskFailureStage(task)]
    if (stageKey) return stageKey
  }
  return state || 'unknown'
}

export function resolveTaskTone(task = {}) {
  if (task.kind === 'legacy') return 'muted'
  if (taskFailureStage(task) === WORKSHOP_COMPONENT_REQUIRED) return 'warning'
  if (['queued', 'waiting'].includes(task.state)) return 'muted'
  if (task.state === 'completed_with_warning') return 'warning'
  return (
    {
      active: 'info',
      attention: 'warning',
      failed: 'danger',
      completed: 'success',
      cancelled: 'muted'
    }[task.stateGroup] || 'info'
  )
}

const ITEM_TONE_ICON = Object.freeze({
  success: 'check',
  danger: 'close',
  warning: 'warning',
  waiting: 'clock',
  muted: 'minus-circle',
  info: 'clock'
})

/**
 * 任务项的展示：{ key, tone, icon }。key 对应 taskCenter.itemStates 下的文案键。
 * 排队类（等依赖、等下载、等部署）用灰色时钟，选组件、等授权用橙色。
 */
export function resolveItemPresentation(item = {}) {
  const state = text(item?.state)
  if (item?.failure_stage === WORKSHOP_COMPONENT_REQUIRED) {
    return { key: WORKSHOP_COMPONENT_REQUIRED, tone: 'warning', icon: ITEM_TONE_ICON.warning }
  }
  if (isSelectionPendingItem(item)) {
    return { key: 'selecting', tone: 'warning', icon: ITEM_TONE_ICON.warning }
  }
  if (['installed', 'file_ready', 'skipped_installed', 'completed'].includes(state)) {
    return { key: state, tone: 'success', icon: ITEM_TONE_ICON.success }
  }
  if (['failed', 'precheck_blocked'].includes(state)) {
    return { key: state, tone: 'danger', icon: ITEM_TONE_ICON.danger }
  }
  if (['waiting_authorization', 'authenticating'].includes(state)) {
    return { key: state, tone: 'warning', icon: ITEM_TONE_ICON.warning }
  }
  if (['waiting_dependency', 'waiting_artifact', 'waiting_install', 'created'].includes(state)) {
    return { key: state, tone: 'muted', icon: ITEM_TONE_ICON.waiting }
  }
  if (['skipped', 'cancelled'].includes(state)) {
    return { key: state, tone: 'muted', icon: ITEM_TONE_ICON.muted }
  }
  return { key: state, tone: 'info', icon: ITEM_TONE_ICON.info }
}
