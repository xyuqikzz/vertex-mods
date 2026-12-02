import { projectRuleEvidence, safeEvidenceText as safeText, safeRuleRelativePath as relative } from '../ai/agent/tools/ruleEvidencePrivacy.js'
import path from 'node:path'
import { digest, fail } from './store.js'
import { projectOpen } from './projection.js'

const failureStates = new Set(['failed', 'partial_failed', 'precheck_blocked'])
const ruleStages = new Set(['rule_missed', 'rule_compile_failed'])
const norm = (v) =>
  String(v || '')
    .trim()
    .toLowerCase()
export function resolveRecoveryGame(job, games) {
  const source = norm(job.source)
  const key = norm(job.game_key)
  const prefix = source + ':'
  const keyId = key.startsWith(prefix) ? key.slice(prefix.length) : ''
  let candidates = games.filter((row) => norm(row.source) === source)
  if (keyId)
    candidates = candidates.filter((row) =>
      [row.source_id, row.source_slug, row.app_id].some((v) => norm(v) === keyId)
    )
  if (job.game_root) {
    const root = path.resolve(job.game_root).toLowerCase()
    candidates = candidates.filter(
      (row) => row.client_root_path && path.resolve(row.client_root_path).toLowerCase() === root
    )
  }
  return (keyId || job.game_root) && candidates.length === 1 ? candidates[0] : null
}
export function recoveryCategory(stage, unsupported) {
  if (unsupported || stage === 'unsupported_package') return 'unsupported'
  if (ruleStages.has(stage)) return 'rule'
  if (/download|network|authorization/.test(stage)) return 'download'
  return 'other'
}

// 分享的是这个任务项的诊断快照，外部调用者不能提供本地文件或游戏标识来替换证据。
export async function readTaskRecovery(jobId, deps) {
  const job = deps.getJob(jobId)
  if (!job || !failureStates.has(job.state)) throw fail('task_not_failed')
  const game = resolveRecoveryGame(job, deps.games())
  const diagnosis = await deps.diagnose(jobId)
  if (!diagnosis?.success) throw fail('diagnosis_unavailable')
  const summary = diagnosis.diagnosis?.summary || {}
  const stage = String(summary.primaryFailureStage || job.failure_stage || '')
  const assessments = diagnosis.packageAssessments || []
  const category = recoveryCategory(
    stage,
    assessments.some((a) => a.packageSupport?.supported === false)
  )
  const items = deps.getItems(jobId)
  const candidates = items.filter(
    (i) => i.state === 'failed' && (category !== 'rule' || ruleStages.has(i.failure_stage))
  )
  const item = candidates[0] || (items.length === 1 ? items[0] : null)
  const target =
    item && deps.artifact(item.artifact_key)?.file_path ? { jobId, itemId: item.item_id } : null
  const evidence = {
    category,
    stage: safeText(stage),
    source: safeText(job.source),
    taskTitle: safeText(job.title),
    itemTitle: safeText(item?.title),
    sampleAvailable: false,
    archiveEntries: [],
    errors: [],
    stackFrames: []
  }
  const failure = diagnosis.diagnosis?.primaryFailure || {}
  const logs = deps
    .logs(jobId)
    .filter((l) => /error|warn/.test(l.level))
    .slice(0, 6)
  evidence.errors = [
    ...new Set(
      [failure.message, ...logs.map((l) => l.message)].map((v) => safeText(v)).filter(Boolean)
    )
  ].slice(0, 4)
  for (const log of logs) {
    // 只分享函数名，栈行里的文件路径、参数、行号和日志元数据保留在本机。
    const raw = [log.message, log.detail_json].join('\n').replace(/\\n/g, '\n')
    for (const match of raw.matchAll(/^\s*at\s+([\w$.<>-]{1,80})\s+\(/gm)) {
      if (!evidence.stackFrames.includes(match[1])) evidence.stackFrames.push(match[1])
      if (evidence.stackFrames.length >= 8) break
    }
    if (evidence.stackFrames.length >= 8) break
  }
  if (target && category !== 'download' && category !== 'unsupported') {
    const archive = await deps.inspect(target).catch(() => null)
    if (archive?.success) {
      evidence.sampleAvailable = true
      evidence.archiveEntries = (archive.entries || [])
        .slice(0, 80)
        .map((e) => ({
          path: relative(e.relativePath),
          type: e.type === 'directory' ? 'directory' : 'file'
        }))
        .filter((e) => e.path)
      evidence.archiveTruncated = !!archive.summary?.truncated || (archive.entries || []).length !== evidence.archiveEntries.length ||
        Number(archive.summary?.total || 0) > evidence.archiveEntries.length
      if (archive.packageSupport?.supported === false) evidence.category = 'unsupported'
    }
  }
  const current = game && evidence.category === 'rule' ? await deps.rule(game.id) : null
  if (current) {
    const clean = projectRuleEvidence(current.ruleJson)
    evidence.currentRule = {
      version: current.ruleVersion, origin: current.origin, ruleJson: clean.value,
      truncated: clean.truncated, redacted: clean.redacted
    }
  }
  evidence.draftMode = evidence.archiveTruncated || evidence.currentRule?.truncated || evidence.currentRule?.redacted
    ? 'patch' : 'full'
  evidence.canDraft = Boolean(
    evidence.category === 'rule' && target && evidence.sampleAvailable && current?.writable
  )
  const stamp = digest([
    job.job_id,
    job.state,
    job.updated_at,
    game?.id,
    item?.item_id,
    item?.artifact_key,
    evidence, digest(current?.ruleJson || null)
  ])
  return { gameId: game?.id || 0, target, evidence, stamp }
}
export function recoveryPreviewHash(preview) {
  if (!preview?.success || !preview.matched || !preview.mappings?.length)
    throw fail('sample_not_matched')
  return digest([
    preview.selected?.ruleId,
    preview.mappingFingerprint,
    preview.summary,
    preview.mappings
  ])
}

export function recoveryFilePreview(result) {
  return {
    success: result?.success === true,
    matched: result?.matched === true,
    ...(result?.errorCode ? { errorCode: safeText(result.errorCode, 100) } : {}),
    summary: projectOpen(result?.summary || {}),
    mappings: (result?.mappings || [])
      .slice(0, 100)
      .map((item) => ({ source: relative(item.source), target: relative(item.target) }))
  }
}
