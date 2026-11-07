import {
  FAILURE_STAGE,
  ITEM_STATE,
  JOB_STATE,
  LEGACY_ACTIVE_ITEM_STATES,
  TERMINAL_ITEM_STATES,
  parseJsonObject,
  toSafeNumber
} from './contracts.js'

// 任务是否处于停止态（取消/暂停），用于在阶段边界中止后续执行。
export function isJobStopped(job = {}) {
  return [JOB_STATE.CANCELLED, JOB_STATE.PAUSED].includes(job?.state)
}

// 安装项是否已处于终态（终态项的状态流转应被忽略，避免回写覆盖）。
export function isItemTransitionIgnorable(item = {}) {
  return TERMINAL_ITEM_STATES.has(item?.state)
}

function resolveItemMetadata(item = {}) {
  return item?.metadata && typeof item.metadata === 'object'
    ? item.metadata
    : parseJsonObject(item?.metadata_json, {})
}

// 安装包需要选组件时，任务项停在 precheck_blocked，元数据里带 selectionRequest。
export function hasPendingSelection(item = {}) {
  return (
    item?.state === ITEM_STATE.PRECHECK_BLOCKED &&
    Boolean(resolveItemMetadata(item).selectionRequest)
  )
}

export const SELECTION_PENDING_STEP = '等待选择组件'

export function buildSelectionPendingFailure() {
  return {
    stage: FAILURE_STAGE.SELECTION_REQUIRED,
    message: '安装包需要选择组件',
    userAction: '在任务中心选择要安装的组件后继续',
    recoverable: true
  }
}

// 未结束的任务项按「需要用户处理 → 正在执行 → 排队等待 → 未开始」挑一个代表整个任务，
// 避免排在前面的「等待依赖」盖住后面真正要用户授权的任务项。
const UNFINISHED_ITEM_STATE = Object.freeze({
  [ITEM_STATE.WAITING_AUTHORIZATION]: [0, JOB_STATE.WAITING_USER_ACTION, '等待 Nexus 授权'],
  [ITEM_STATE.AUTHENTICATING]: [0, JOB_STATE.WAITING_USER_ACTION, '正在处理 Nexus 授权'],
  [ITEM_STATE.DOWNLOADING]: [1, JOB_STATE.DOWNLOADING, '下载中'],
  [ITEM_STATE.DOWNLOADED]: [1, JOB_STATE.DOWNLOADED, '下载完成'],
  [ITEM_STATE.INSPECTING_ARCHIVE]: [1, JOB_STATE.PREVIEWING, '解析安装包'],
  [ITEM_STATE.PREVIEWING]: [1, JOB_STATE.PREVIEWING, '生成安装预案'],
  [ITEM_STATE.DEPLOYING]: [1, JOB_STATE.INSTALLING, '部署文件'],
  // 排队类：用户无事可做，归「进行中」（policy 里 waiting 属于 active 组）。
  [ITEM_STATE.WAITING_INSTALL]: [2, JOB_STATE.WAITING, '等待同一游戏的其他安装完成'],
  [ITEM_STATE.WAITING_ARTIFACT]: [2, JOB_STATE.WAITING, '等待同一文件下载完成'],
  [ITEM_STATE.WAITING_DEPENDENCY]: [2, JOB_STATE.WAITING, '等待依赖安装完成'],
  [ITEM_STATE.CREATED]: [3, JOB_STATE.QUEUED, '已排队']
})
const QUEUED_ITEM_STATE = UNFINISHED_ITEM_STATE[ITEM_STATE.CREATED]
const LEGACY_INSTALLING_ITEM_STATE = [1, JOB_STATE.INSTALLING, '部署文件']

function describeUnfinishedItem(item = {}) {
  if (UNFINISHED_ITEM_STATE[item.state]) return UNFINISHED_ITEM_STATE[item.state]
  // 旧版本留下的 installing / recording / health_checking 都发生在部署阶段；prechecking 当作未开始。
  if (LEGACY_ACTIVE_ITEM_STATES.includes(item.state) && item.state !== 'prechecking') {
    return LEGACY_INSTALLING_ITEM_STATE
  }
  return QUEUED_ITEM_STATE
}

/**
 * 由任务项状态汇总任务状态。
 * 返回 { state, progress, currentStep }；需要用户选组件时另带 failureStage / failure，
 * 由调用方写回任务，列表不读任务项也能认出「选择组件」。
 */
export function summarizeJobState(items = []) {
  const safeItems = Array.isArray(items) ? items : []
  if (!safeItems.length) {
    return {
      state: JOB_STATE.FAILED,
      progress: 0,
      currentStep: '没有可安装项'
    }
  }

  const installedCount = safeItems.filter((item) =>
    [ITEM_STATE.INSTALLED, ITEM_STATE.FILE_READY, ITEM_STATE.SKIPPED_INSTALLED].includes(item.state)
  ).length
  const failedCount = safeItems.filter((item) => item.state === ITEM_STATE.FAILED).length
  const blockedCount = safeItems.filter((item) => item.state === ITEM_STATE.PRECHECK_BLOCKED).length
  const cancelledCount = safeItems.filter((item) => item.state === ITEM_STATE.CANCELLED).length
  const progress = Math.round(
    safeItems.reduce((sum, item) => sum + toSafeNumber(item.progress, 0), 0) / safeItems.length
  )
  const unfinishedItems = safeItems.filter((item) => !TERMINAL_ITEM_STATES.has(item.state))

  if (installedCount === safeItems.length) {
    const downloadOnly = safeItems.every((item) => item.state === ITEM_STATE.FILE_READY)
    return {
      state: JOB_STATE.COMPLETED,
      progress: 100,
      currentStep: downloadOnly ? '下载完成' : '安装完成'
    }
  }
  if (cancelledCount === safeItems.length) {
    return {
      state: JOB_STATE.CANCELLED,
      progress,
      currentStep: '任务已取消'
    }
  }

  if (unfinishedItems.length) {
    const representative = unfinishedItems.reduce((best, item) =>
      describeUnfinishedItem(item)[0] < describeUnfinishedItem(best)[0] ? item : best
    )
    const [, state, currentStep] = describeUnfinishedItem(representative)
    return { state, progress, currentStep }
  }

  if (cancelledCount > 0) {
    return {
      state: JOB_STATE.CANCELLED,
      progress,
      currentStep: '任务已取消'
    }
  }
  // 要选组件优先：选完后重试会把失败和阻断的任务项一起重置，其余任务项是否已装好不影响。
  if (safeItems.some(hasPendingSelection)) {
    return {
      state: JOB_STATE.PRECHECK_BLOCKED,
      progress,
      currentStep: SELECTION_PENDING_STEP,
      failureStage: FAILURE_STAGE.SELECTION_REQUIRED,
      failure: buildSelectionPendingFailure()
    }
  }
  if (blockedCount === safeItems.length) {
    return {
      state: JOB_STATE.PRECHECK_BLOCKED,
      progress,
      currentStep: '预检阻断'
    }
  }
  if ((failedCount > 0 || blockedCount > 0) && installedCount > 0) {
    return {
      state: JOB_STATE.PARTIAL_FAILED,
      progress,
      currentStep: '部分安装项失败'
    }
  }
  if (failedCount > 0 || blockedCount > 0) {
    return {
      state: blockedCount > 0 && failedCount === 0 ? JOB_STATE.PRECHECK_BLOCKED : JOB_STATE.FAILED,
      progress,
      currentStep: blockedCount > 0 && failedCount === 0 ? '预检阻断' : '安装失败'
    }
  }
  return {
    state: JOB_STATE.COMPLETED,
    progress,
    currentStep: '安装完成'
  }
}
