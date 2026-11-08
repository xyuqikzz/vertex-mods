import { toPlainJson } from '../../../../shared/utils/values.js'
import { appendTruncationMeta, MAX_AGENT_MODEL_CANDIDATES } from '../../../../shared/ai/conversation/ai-agent-candidates.js'
export { collectCandidates, collectPageContextCandidates, mergeCandidates, MAX_AGENT_MODEL_CANDIDATES } from '../../../../shared/ai/conversation/ai-agent-candidates.js'
import { sanitizeForModel } from '../../../../shared/ai/tools/ai-agent-model-sanitizer.js'

const MODEL_ARRAY_LIMITS = Object.freeze({
  records: MAX_AGENT_MODEL_CANDIDATES,
  tasks: 10,
  conflicts: 20,
  mods: 50,
  games: 50
})

function truncateModelArray(result = {}, key = '', limit = 0) {
  if (!Array.isArray(result[key])) return
  const total = result[key].length
  result[key] = result[key]
    .slice(0, limit)
    .map((item) => sanitizeForModel(item))
    .filter((item) => typeof item !== 'undefined')
  appendTruncationMeta(result, key, total, result[key].length, limit)
}

export function shrinkToolResultForModel(nameOrResult = '', maybeResult = undefined) {
  const hasToolName = typeof nameOrResult === 'string'
  const name = hasToolName ? nameOrResult : ''
  const result = hasToolName ? maybeResult || {} : nameOrResult || {}
  const plainResult = toPlainJson(result, {})
  const safeResult = sanitizeForModel(plainResult)
  if (!safeResult || typeof safeResult !== 'object') {
    return safeResult
  }
  if (plainResult.document?.content && name === 'vertex.install.archive.inspect') {
    // Paginated documents already have a bounded size. Preserve that complete page;
    // slicing again would silently skip text at document.nextOffset.
    safeResult.document = { ...sanitizeForModel(plainResult.document), content: sanitizeForModel(plainResult.document.content.slice(0, 8000), 0, 'evidenceContent') }
  }
  if (Array.isArray(plainResult.selectionRequests)) {
    safeResult.selectionRequests = plainResult.selectionRequests.slice(0, 50).map((entry) => ({
      itemId: entry.itemId, selectionRequest: sanitizeForModel(entry.selectionRequest)
    }))
  }

  if (name === 'vertex.install.tasks') {
    const tasks = Array.isArray(plainResult.tasks)
      ? plainResult.tasks
      : Array.isArray(plainResult.records)
        ? plainResult.records
        : []
    if (Array.isArray(plainResult.tasks) || Array.isArray(plainResult.records)) {
      safeResult.tasks = tasks
      delete safeResult.records
      truncateModelArray(safeResult, 'tasks', MODEL_ARRAY_LIMITS.tasks)
    }
    return safeResult
  }

  for (const [key, limit] of Object.entries(MODEL_ARRAY_LIMITS)) {
    if (Array.isArray(plainResult[key])) {
      safeResult[key] = plainResult[key]
    }
    truncateModelArray(safeResult, key, limit)
  }
  return safeResult
}
