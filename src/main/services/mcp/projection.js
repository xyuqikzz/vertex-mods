import { isPrivateRuleValue, projectRuleEvidence } from '../ai/agent/tools/ruleEvidencePrivacy.js'
// 对外结果仅保留声明的业务字段；原始计划、凭据和内部执行能力不会跨过此边界。
const allowed = new Set(
  `success total games game gameId name englishName source sourceId sourceSlug appId installRootConfigured serverInstalled clientModCount serverModCount updatedAt deployDomains endpointType deployDomain targetRootConfigured modSummary activeCount disabledCount mods installedModId modId optionId sourceModKey optionName version isActive priorityOrder installModel profileName installedAt record records title author summary description fileId id files fileName size versionName versions catalogs offset limit page nextOffset hasMore downloadCount endorsements category tags dependencies supportedSources unsupportedSources capabilities status enabled available key reasonCode contract engineVersion schemaVersion capabilities documents documentCount sections heading level content text sectionOffset nextSectionOffset length lineStart lineEnd conflicts conflictCount totalConflicts totalConflictPaths conflictPaths conflictFiles targetRelativePath pathLabel owners ownerModId modName modSource priority isEffective candidateRef planRef taskRef operationId progress stage state currentStep completionState verified completed failed cancelled cancelable warnings risks selectionRequest binding selected groups options required min max label value default disabled children planSummary canSubmit decisionState missingDecisionData items result statistics evidence verification installState installProgress fileCount totalFiles checks passed passedCount failedCount failedChecks verificationStatus sourceLabel`.split(
    /\s+/
  )
)
const sensitive =
  /(?:api.?key|cookie|password|secret|authorization|download.?url|token|game.?root|staging|full.?path|absolute.?path)/i
for (const key of 'data job health checks failedChecks summary search detail install installPlan installRuleConfig ai dependencies localProfile sourceModpack share import offline capabilityCheck capability supported isToolSource packageTasks installTasks steps type code evidenceCount nextActions reason stageLabel itemId selectionRequests totalItems completedItems failedItems cancelledItems'.split(
  ' '
))
  allowed.add(key)
for (const key of 'diagnostics blockers primaryFailure primaryFailureStage recordedFailureStage recoverable readyToRetry repairRequired packageAssessments packageSupport section errorCode sourceFileId riskLevel conflictLevel gameName totalCount addCount overwriteCount removeCount skipCount'.split(
  ' '
))
  allowed.add(key)
export function redactText(value) {
  return String(value)
    .slice(0, 12000)
    .replace(/\b[A-Za-z]:[\\/][^\s"'<>]+/g, '[path]')
    .replace(/(?:\\\\[^\s]+|\/(?:Users|home|tmp|var|mnt)\/[^\s]+)/g, '[path]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[url]')
    .replace(
      /(?:Bearer\s+\S+|(?:api.?key|token|secret|password|cookie)\s*[:=]\s*[^\s,;]+)/gi,
      '[redacted]'
    )
}
// 规则与包检查工具的输出本身已在内置工具里脱敏，结构较深且字段多（映射表、目录、规则 JSON），
// 不适合逐字段白名单：这里按“拒绝名单 + 字符串脱敏”投影，仍去掉内部引用、绝对路径、URL 和凭据。
const openDenied =
  /^(?:archiveRef|jobId|itemId|run|inputs|raw|remoteRecord|event|signal|stagingPath|stagingToken|inspectToken|archivePath|filePath|gameRoot|installRoot|targetRoot|sourceRoot|packageKey|pathHash)$/
const openSensitive =
  /(?:api.?key|cookie|password|secret|authorization|token|download.?url|^url$|absolute.?path|full.?path)/i
export function projectOpen(value, depth = 0, field = '') {
  if (depth > 12) return null
  if (typeof value === 'string')
    return field === 'pointer' ? projectRuleEvidence({ pointer: value }).value.pointer : redactText(value)
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value
  if (Array.isArray(value))
    return value.slice(0, 200).map((item) => projectOpen(item, depth + 1, field))
  if (typeof value !== 'object') return null
  const result = {}
  for (const [key, entry] of Object.entries(value)) {
    if (openDenied.test(key) || openSensitive.test(key)) continue
    result[key] = isPrivateRuleValue(value, key) ? '[redacted]' : projectOpen(entry, depth + 1, key)
  }
  return result
}
export function project(value, depth = 0, preserveDocumentContent = false, field = '') {
  if (depth > 10) return null
  if (typeof value === 'string')
    return preserveDocumentContent && field === 'content' ? value : redactText(value)
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value
  if (Array.isArray(value))
    return value
      .slice(0, 100)
      .map((item) => project(item, depth + 1, preserveDocumentContent, field))
  const result = {}
  for (const [key, entry] of Object.entries(value)) {
    if (allowed.has(key) && !sensitive.test(key))
      result[key] = project(entry, depth + 1, preserveDocumentContent, key)
  }
  return result
}
