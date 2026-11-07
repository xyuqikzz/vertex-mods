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
  return createHash('sha256')
    .update(
      JSON.stringify(normalize(Object.fromEntries(fields.map((key) => [key, plan[key] ?? null]))))
    )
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
