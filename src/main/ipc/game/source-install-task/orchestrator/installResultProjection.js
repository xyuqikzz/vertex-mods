/**
 * orchestrator/installResultProjection.js — 安装结果投影（纯函数）
 *
 * 从执行结果中解析 installPlan / reconcileResult，把实际部署方式合并回计划快照，
 * 并对 changeSet / candidatePlans 做截断压缩，便于持久化与前端展示。
 */
import { deploymentOutcome } from '../../../../services/deployment/installRecovery.js'
import { stringifyJson, toPlainJson, toSafeText } from '../contracts.js'

export function resolveInstallPlanFromResult(result = {}) {
  const previewResult =
    result.previewResult && typeof result.previewResult === 'object' ? result.previewResult : {}
  const installResult =
    result.installResult && typeof result.installResult === 'object' ? result.installResult : {}
  if (previewResult.installPlan && typeof previewResult.installPlan === 'object') {
    return previewResult.installPlan
  }
  const nestedPlan = installResult.error?.details?.result?.installPlan
  if (nestedPlan && typeof nestedPlan === 'object') return nestedPlan
  if (installResult.installPlan && typeof installResult.installPlan === 'object') {
    return installResult.installPlan
  }
  if (result.installPlan && typeof result.installPlan === 'object') {
    return result.installPlan
  }
  return {}
}

export function resolveReconcileResultFromResult(result = {}) {
  const envelope = result.installResult || result
  const install = envelope.error?.details?.result || envelope
  const reconcile = install.reconcileResult || install.deployReconcileResult || result.reconcileResult || {}
  if (install.success !== false) return reconcile
  // Lifecycle, DB or file compensation can fail after the initial deployment succeeded.
  const fields = ['success', 'status', 'message', 'transactionId', 'sessionId',
    'rollbackComplete', 'rollbackFailures', 'needRecovery', 'recoveryPath']
  return { ...reconcile, ...Object.fromEntries(fields.filter((k) => install[k] !== undefined).map((k) => [k, install[k]])) }
}

function normalizeDeployFallbackReasons(value = []) {
  return Array.isArray(value)
    ? value
        .map((item) => ({
          from: toSafeText(item?.from),
          to: toSafeText(item?.to),
          reason: toSafeText(item?.reason)
        }))
        .filter((item) => item.from || item.to || item.reason)
    : []
}

export function mergeDeployExecutionIntoPlan(plan = {}, reconcileResult = {}) {
  const safePlan = toPlainJson(plan, {})
  const deployMethods = Array.isArray(reconcileResult.deployMethods)
    ? reconcileResult.deployMethods
    : []
  const firstMethod = deployMethods.find((item) => toSafeText(item?.method))
  if (!firstMethod) {
    return safePlan
  }

  const method = toSafeText(firstMethod.method)
  const currentStrategy =
    safePlan.deployStrategy && typeof safePlan.deployStrategy === 'object'
      ? safePlan.deployStrategy
      : {}
  const currentFallbackReasons = normalizeDeployFallbackReasons(currentStrategy.fallbackReasons)
  const actualFallbackReasons = deployMethods.flatMap((entry) => normalizeDeployFallbackReasons(entry.fallbackReasons))
  const hasExecutionEvidence = deployMethods.every((entry) => Array.isArray(entry.fallbackReasons))

  return {
    ...safePlan,
    deployStrategy: {
      ...currentStrategy,
      strategy: method,
      actual: method,
      fallbackReasons: hasExecutionEvidence || actualFallbackReasons.length
        ? actualFallbackReasons
        : currentFallbackReasons,
      fallback: hasExecutionEvidence || actualFallbackReasons.length
        ? actualFallbackReasons.map((item) => item.to).filter(Boolean)
        : Array.isArray(currentStrategy.fallback)
          ? currentStrategy.fallback
          : [],
      executionMethods: deployMethods
    }
  }
}

export function compactChangeSet(changeSet = {}) {
  const entries = Array.isArray(changeSet.entries)
    ? changeSet.entries
    : Array.isArray(changeSet.items)
      ? changeSet.items
      : []
  return {
    ...toPlainJson(changeSet, {}),
    entries: entries.slice(0, 50),
    items: entries.slice(0, 50),
    truncated: entries.length > 50,
    totalCount: entries.length
  }
}

export function compactInstallPlan(plan = {}) {
  const safePlan = toPlainJson(plan, {})
  if (!safePlan || typeof safePlan !== 'object') {
    return {}
  }
  return {
    ...safePlan,
    changeSet: compactChangeSet(safePlan.changeSet || {}),
    candidatePlans: Array.isArray(safePlan.candidatePlans)
      ? safePlan.candidatePlans.slice(0, 20)
      : []
  }
}

export function buildInstallPlanSnapshotPatch(installResult = {}) {
  const plan = resolveInstallPlanFromResult(installResult)
  const reconcileResult = resolveReconcileResultFromResult(installResult)
  const hasPlan = plan && Object.keys(plan).length > 0
  if (!hasPlan && !Object.keys(reconcileResult).length) return
  const transaction = plan?.transactionPlan || plan?.transaction || {}
  const planSnapshot = mergeDeployExecutionIntoPlan(plan || {}, reconcileResult)
  const transactionId = toSafeText(
    reconcileResult.transactionId ||
      reconcileResult.deployTransactionId ||
      transaction.transactionId
  )
  const transactionStatus = Object.keys(reconcileResult).length
    ? deploymentOutcome(reconcileResult) : transaction.state || 'prepared'
  const rollbackStatus = ['needs_repair', 'rolled_back'].includes(transactionStatus)
    ? transactionStatus : transactionStatus === 'failed' ? 'none' : transaction.rollbackPolicy ? 'available' : 'none'
  return {
    ...(hasPlan ? {
      install_plan_json: stringifyJson(compactInstallPlan(planSnapshot), '{}'),
      conflict_json: stringifyJson(planSnapshot.conflictResult || {}, '{}'),
      change_set_json: stringifyJson(compactChangeSet(planSnapshot.changeSet || {}), '{}')
    } : {}),
    transaction_id: transactionId,
    transaction_status: transactionStatus,
    rollback_status: rollbackStatus,
    rollback_error: rollbackStatus === 'needs_repair' ? [
      reconcileResult.message, ...(reconcileResult.rollbackFailures || []).map((f) => [f.path || f.targetPath, f.message || f.error].filter(Boolean).join(' · ')),
      reconcileResult.recoveryPath
    ].filter(Boolean).join(' · ') : ''
  }
}
