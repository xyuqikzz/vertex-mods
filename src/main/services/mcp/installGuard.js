import { AsyncLocalStorage } from 'node:async_hooks'
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { isRealPathInside } from '../../ipc/game/install-engine/pathSafety.js'
import { projectRuleEvidence, sensitiveConfigField } from '../ai/agent/tools/ruleEvidencePrivacy.js'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mcpText } from '../../../shared/mcp/messages.js'

export function gameFingerprint(row) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        row?.id,
        row?.app_id,
        row?.source,
        row?.source_id,
        row?.source_slug,
        row?.client_root_path,
        row?.client_exe_path
      ])
    )
    .digest('hex')
}
export async function archiveHash(filePath, signal) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath, { signal })) hash.update(chunk)
  return hash.digest('hex')
}
// 只比较用户审阅的部署语义，不包括每次预检生成的临时目录、令牌和时间。
export function previewFingerprint(plan = {}) {
  const normalize = (value) => {
    if (Array.isArray(value)) return value.map(normalize)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter(
          (key) =>
            !/^(sourcePath|originalSourcePath|sourceBoundaryRoot|sourceRoot|sourceAbsolutePath|stagingPath|createdAt|updatedAt|inspectToken|packageKey)$/.test(
              key
            )
        )
        .map((key) => [key, normalize(value[key])])
    )
  }
  const fields = [
    'targetRoot',
    'targetRelativePath',
    'targetBaseType',
    'operations',
    'changeSet',
    'conflictResult',
    'warnings',
    'risks',
    'postInstallSteps',
    'onEnableSteps',
    'onDisableSteps',
    'onUninstallSteps'
  ]
  const declarative = plan.replayContext?.declarative || {}
  // 配置值中的 sourcePath 等是业务字段，也必须绑定。仅文件操作忽略临时暂存位置。
  const canonical = (v) => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v
  return createHash('sha256')
    .update(JSON.stringify([normalize(Object.fromEntries(fields.map((key) => [key, plan[key] ?? null]))),
      canonical(declarative.config || []), canonical(declarative.configEvidence || [])]))
    .digest('hex')
}
export function assertMcpGameTarget(approval, database) {
  const row = database.get('SELECT * FROM games WHERE id=?', [approval.gameId])
  if (!row || gameFingerprint(row) !== approval.targetFingerprint) {
    throw Object.assign(new Error(mcpText(approval.locale, 'errors.plan_changed')), {
      code: 'plan_changed'
    })
  }
}
export async function verifyMcpInstallApproval(approval, filePath, signal) {
  const { default: database } = await import('../../db/dbInstance.js')
  assertMcpGameTarget(approval, database)
  if ((await archiveHash(filePath, signal)) !== approval.archiveHash) {
    throw Object.assign(new Error(mcpText(approval.locale, 'errors.plan_changed')), {
      code: 'plan_changed'
    })
  }
  return () => assertMcpGameTarget(approval, database)
}

const installApproval = new AsyncLocalStorage()
export function withMcpInstallApproval(approval, action) {
  return approval ? installApproval.run(approval, action) : action()
}

export async function installTargetStamp(plan = {}) {
  const hash = createHash('sha256')
  const paths = [...new Set((plan.operations || []).map((op) => op.targetPath || op.to || op.target))].sort()
  for (const file of paths) {
    if (!file || !path.isAbsolute(file) || !plan.targetRoot || !isRealPathInside(plan.targetRoot, file))
      throw Object.assign(new Error('plan_changed'), { code: 'plan_changed' })
    const stat = await lstat(file, { bigint: true }).catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    const identity = (info) => info && [info.mode, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String).join(':')
    const before = identity(stat)
    let content = ''
    if (stat?.isFile()) {
      content = await archiveHash(file)
      if (identity(await lstat(file, { bigint: true })) !== before)
        throw Object.assign(new Error('plan_changed'), { code: 'plan_changed' })
    }
    hash.update(JSON.stringify([file, before, content]))
  }
  return hash.digest('hex')
}

export async function assertLockedMcpInstall(resolvePlan, gameId, database) {
  const approval = installApproval.getStore()
  if (!approval) return
  assertMcpGameTarget(approval, database)
  const plan = typeof resolvePlan === 'function' ? resolvePlan() : resolvePlan
  if (Number(approval.gameId) !== Number(gameId) || previewFingerprint(plan) !== approval.previewFingerprint ||
      !approval.targetStamp || await installTargetStamp(plan) !== approval.targetStamp)
    throw Object.assign(new Error(mcpText(approval.locale, 'errors.plan_changed')), { code: 'plan_changed' })
}

// 审批只显示相对配置路径和可披露的值；完整值始终参与主进程指纹。
export function configApprovalRows(patches, enabled = true) {
  return (patches || []).flatMap((p) => (p.changes || []).map((change) => {
    const privateField = sensitiveConfigField(change)
    const descriptor = projectRuleEvidence({ pointer: change.pointer, section: change.section,
      key: change.key, line: change.line }).value || {}
    const field = p.format === 'json' ? descriptor.pointer : p.format === 'ini'
      ? [descriptor.section, descriptor.key].filter(Boolean).join(' / ') : descriptor.line
    const value = p.format === 'lines' ? change.present !== false : change.value
    const safe = projectRuleEvidence(value)
    return { path: p.path, base: p.base || 'game', field: privateField && p.format === 'lines' ? '[redacted]' : field,
      action: !enabled ? 'restore' : change.remove || change.present === false ? 'remove' : 'set',
      ...(value !== undefined && !change.remove ? {
        value: privateField || safe.redacted || safe.truncated ? '[redacted]' : JSON.stringify(safe.value)
      } : {}) }
  }))
}
