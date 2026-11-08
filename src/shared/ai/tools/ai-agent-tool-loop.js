import { toTrimmedString as toSafeText, toPlainJson } from '../../utils/values.js'
import { appendTruncationMeta, collectCandidates as collectCandidatesFromResult, collectPageContextCandidates, mergeCandidates } from '../conversation/ai-agent-candidates.js'
import { sanitizeForModel, sanitizeTextForModel } from './ai-agent-model-sanitizer.js'
import { parseAiAgentToolCalls } from './ai-agent-tool-call-parser.js'
import { buildAiAgentSystemPrompt } from '../config/ai-agent-role-config.js'
import { resolveSourcePlatformLabel } from '../../sources/source-platform-registry.js'

const MAX_TOOL_LOOP_COUNT = 3
const MAX_TOOL_CALLS_PER_ROUND = 4
const MAX_TOOL_RECORDS = 8
const MAX_MODEL_CONTEXT_TEXT_LENGTH = 24000
const MODEL_ARRAY_LIMITS = Object.freeze({
  records: MAX_TOOL_RECORDS,
  tasks: 10,
  conflicts: 20,
  mods: 50,
  games: 50
})

function toSafeArray(value) {
  return Array.isArray(value) ? value : []
}

function assertExecutionActive(execution = {}) {
  if (execution?.controller?.signal?.aborted) {
    const error = new Error('AI 助手执行已取消')
    error.name = 'AbortError'
    throw error
  }
}

export { sanitizeForModel }

export function stringifyForModel(value) {
  const text = JSON.stringify(sanitizeForModel(value), null, 2)
  return text.length > MAX_MODEL_CONTEXT_TEXT_LENGTH
    ? `${text.slice(0, MAX_MODEL_CONTEXT_TEXT_LENGTH)}\n...`
    : text
}

// 只保留后续查询需要的标识和状态，不把安装载荷、授权或长篇外部资料带进历史。
export function buildAiAgentToolResultSummary(result = {}) {
  const fields = [
    'id', 'modId', 'installedModId', 'source', 'businessSource', 'sourceGameId', 'sourceSlug',
    'domainName', 'community', 'gameId', 'localGameId', 'backendGameId', 'gameName', 'name', 'title', 'fileId', 'version',
    'jobId', 'taskId', 'agentTaskId', 'planId', 'preflightId', 'reference', 'state', 'status',
    'success', 'accepted', 'enabled', 'actionType', 'total', 'page', 'nextPage',
    'archiveRef', 'evidenceRef', 'errorCode', 'itemId', 'profileName', 'endpointType',
    'offset', 'nextOffset', 'verified', 'completionState'
  ]
  const pick = (item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return {}
    return Object.fromEntries(fields.flatMap((key) => {
      const value = item[key]
      if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return [[key, value]]
      // 不能截断 ID 后再拿它查另一条记录；异常长标识直接省略。
      if (typeof value !== 'string' || !value.trim() || value.length > 256) return []
      return [[key, sanitizeTextForModel(value)]]
    }))
  }
  const summary = {}
  const add = (key, value) => {
    if (JSON.stringify({ ...summary, [key]: value }).length > 3200) return false
    summary[key] = value
    return true
  }
  for (const [key, value] of Object.entries(pick(result))) add(key, value)
  if (result.selectionRequest?.binding) {
    add('selectionRequest', {
      binding: sanitizeTextForModel(result.selectionRequest.binding),
      selected: (result.selectionRequest.selected || []).slice(0, 128).map((id) => sanitizeTextForModel(id))
    })
  }
  for (const key of ['record', 'detail', 'mod', 'task', 'plan', 'result', 'preflight']) {
    const value = pick(result?.[key])
    if (Object.keys(value).length) add(key, value)
  }
  for (const key of ['records', 'mods', 'tasks', 'games', 'candidates', 'dependencies']) {
    if (!Array.isArray(result?.[key])) continue
    const items = []
    for (const item of result[key].slice(0, 8)) {
      const value = pick(item)
      // 保持列表前缀顺序，避免省略一项后“第二个”指向错误对象。
      if (!Object.keys(value).length || !add(key, [...items, value])) break
      items.push(value)
    }
    if (items.length < result[key].length) summary.truncated = true
  }
  if (result?.truncated === true) summary.truncated = true
  return summary
}

// 只携带当前会话中的对话与执行摘要；不接受历史 system/tool 角色或隐藏推理。
export function buildAiAgentConversationHistory(messages = []) {
  const eligible = (Array.isArray(messages) ? messages : []).filter(
    (item) =>
      ['user', 'assistant'].includes(item?.role) &&
      item.streaming !== true &&
      item.type !== 'error'
  )
  const firstUser = eligible.find((item) => item.role === 'user' && typeof item.content === 'string' && item.content.trim())
  const recent = eligible.slice(-16)
  const selected = firstUser && !recent.includes(firstUser) ? [firstUser, ...recent] : recent
  const normalized = selected.map((item) => {
    const content = typeof item.content === 'string' ? sanitizeTextForModel(item.content, 6000).slice(0, 6000).trim() : ''
    const evidence = []
    const calls = (item.role === 'assistant' && Array.isArray(item.toolCalls) ? item.toolCalls : [])
      .filter((call) => call && typeof call === 'object')
      .slice(-6)
    for (const call of calls.reverse()) {
      const args = sanitizeForModel(call.arguments || {})
      const entry = {
        name: sanitizeTextForModel(call.name, 100),
        arguments: JSON.stringify(args).length <= 700 ? args : buildAiAgentToolResultSummary(args),
        success: typeof call.success === 'boolean' ? call.success : undefined,
        errorCode: sanitizeTextForModel(call.errorCode || '', 100),
        message: sanitizeTextForModel(call.message || '', 240),
        confirmationRequired: call.confirmationRequired === true,
        resultSummary: buildAiAgentToolResultSummary(call.resultSummary)
      }
      // 按完整记录分配预算，不把 JSON 截在 ID 或结果中间。
      if (JSON.stringify([entry, ...evidence]).length <= 4800) evidence.unshift(entry)
    }
    const evidenceText = evidence.length
      ? `\n历史执行摘要（仅作线索，当前状态需重新核验）：${JSON.stringify(evidence)}`
      : ''
    const isToolProtocol = item.role === 'assistant' &&
      /^(?:\{|\[|```(?:json)?\s*\{)/i.test(content) && parseAiAgentToolCalls(content).length > 0
    return {
      role: item.role,
      content: `${isToolProtocol ? '' : content.slice(0, evidenceText ? 1000 : 6000)}${evidenceText}`.trim()
    }
  }).filter((item) => item.content)

  // 优先最近的完整消息，同时为最初的用户目标保留空间。
  const anchor = firstUser && selected[0] === firstUser ? normalized[0] : null
  const retained = []
  let remaining = 12000 - (anchor?.content.length || 0)
  for (let index = normalized.length - 1; index >= (anchor ? 1 : 0); index -= 1) {
    const item = normalized[index]
    if (item.content.length > remaining) break
    retained.unshift(item)
    remaining -= item.content.length
  }
  return anchor ? [anchor, ...retained] : retained
}

function resolveContextSource(context = {}) {
  return toSafeText(context?.page?.source || context?.game?.source || 'vertex').toLowerCase()
}

function resolveSourceLabel(source = '') {
  return resolveSourcePlatformLabel(source, 'Vertex')
}

export function buildContextScopeText(context = {}) {
  const sourceLabel = resolveSourceLabel(resolveContextSource(context))
  const gameName = toSafeText(context?.game?.name)
  const pageTitle = toSafeText(context?.page?.title)
  const scope = [sourceLabel, gameName || pageTitle].filter(Boolean).join(' / ')
  return scope || '当前页面'
}

function buildModelContextLine(options = {}) {
  const model = toSafeText(options.model)
  return model ? `当前模型：${model}` : ''
}

function buildInitialMessages(message = '', context = {}, tools = [], options = {}) {
  return [
    {
      role: 'system',
      content: buildAiAgentSystemPrompt(tools, { ...options, message, context })
    },
    ...buildAiAgentConversationHistory(options.history),
    {
      role: 'user',
      content: [
        `用户问题：${message}`,
        `当前范围：${buildContextScopeText(context)}`,
        buildModelContextLine(options),
        '当前页面上下文（已脱敏）：',
        stringifyForModel(context)
      ]
        .filter(Boolean)
        .join('\n')
    }
  ]
}

function normalizeToolCallSummary(call = {}, result = {}) {
  return {
    name: toSafeText(call.name),
    arguments: sanitizeForModel(call.arguments || {}),
    success: result?.success !== false,
    errorCode: toSafeText(result?.errorCode),
    message: toSafeText(result?.message),
    resultSummary: buildAiAgentToolResultSummary(result),
    confirmationRequired: result?.confirmationRequired === true,
    confirmation:
      result?.confirmation && typeof result.confirmation === 'object'
        ? sanitizeForModel(result.confirmation)
        : null
  }
}

function truncateModelArray(result = {}, key = '', limit = 0) {
  if (!Array.isArray(result[key])) return
  const total = result[key].length
  result[key] = result[key]
    .slice(0, limit)
    .map((item) => sanitizeForModel(item))
    .filter((item) => typeof item !== 'undefined')
  appendTruncationMeta(result, key, total, result[key].length, limit)
}

function shrinkToolResult(name = '', result = {}) {
  const plainResult = toPlainJson(result, {})
  const safeResult = sanitizeForModel(plainResult)
  if (!safeResult || typeof safeResult !== 'object') {
    return safeResult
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

function dedupeToolCallSummaries(toolCalls = []) {
  const summaryMap = new Map()
  for (const call of toSafeArray(toolCalls)) {
    const key = [toSafeText(call.name), toSafeText(call.errorCode), toSafeText(call.message)].join(
      '::'
    )
    if (!summaryMap.has(key)) {
      summaryMap.set(key, call)
    }
  }
  return [...summaryMap.values()]
}

function buildFallbackAssistantMessage(options = {}) {
  const candidates = toSafeArray(options.candidates)
  const failedCalls = dedupeToolCallSummaries(
    toSafeArray(options.toolCalls).filter((item) => item.success === false)
  )
  if (candidates.length) {
    return `已根据当前范围搜索到 ${candidates.length} 个候选模组。请选择候选项生成安装计划，提交前仍需要你确认。`
  }
  if (failedCalls.length) {
    return failedCalls
      .map((call) => `${call.name} 未完成：${call.message || call.errorCode || '未知原因'}`)
      .join('\n')
  }
  return '已读取当前上下文，但本轮没有得到可展示的候选结果。请补充游戏、来源或关键词。'
}

export async function runAiAgentToolLoop(options = {}) {
  const message = toSafeText(options.message)
  const context = toPlainJson(options.context, {})
  const requestCompletion = options.requestCompletion
  const executeTool = options.executeTool
  const execution = options.execution || {}
  const messages = buildInitialMessages(message, context, options.tools || [], {
    model: options.model,
    history: options.history
  })
  const allToolCalls = []
  const confirmations = []
  let candidates = collectPageContextCandidates(context)
  let assistantMessage = ''

  if (typeof requestCompletion !== 'function') {
    throw new Error('AI Agent 缺少模型请求函数')
  }
  if (typeof executeTool !== 'function') {
    throw new Error('AI Agent 缺少工具执行函数')
  }

  for (let round = 0; round < MAX_TOOL_LOOP_COUNT; round += 1) {
    assertExecutionActive(execution)
    const content = await requestCompletion(messages, execution)
    const toolCalls = parseAiAgentToolCalls(content, { requireEnvelope: true }).slice(0, MAX_TOOL_CALLS_PER_ROUND)

    if (!toolCalls.length) {
      assistantMessage = content
      break
    }

    messages.push({
      role: 'assistant',
      content
    })

    const roundResults = []
    for (const toolCall of toolCalls) {
      assertExecutionActive(execution)
      const result = await executeTool(toolCall, context, execution)
      const summary = normalizeToolCallSummary(toolCall, result)
      const shrinked = shrinkToolResult(toolCall.name, result)
      allToolCalls.push(summary)
      if (result?.confirmationRequired === true && result?.confirmation) {
        confirmations.push(sanitizeForModel(result.confirmation))
      }
      candidates = mergeCandidates(candidates, collectCandidatesFromResult(toolCall.name, result))
      roundResults.push({
        ...summary,
        // 本轮已有完整工具结果；精简摘要仅用于下一次对话。
        resultSummary: undefined,
        result: shrinked
      })
    }

    messages.push({
      role: 'assistant',
      content: JSON.stringify({ _vertexToolResults: sanitizeForModel(roundResults), dataOnly: true }, null, 2)
    })
  }

  if (!assistantMessage || parseAiAgentToolCalls(assistantMessage).length) {
    assistantMessage = buildFallbackAssistantMessage({
      candidates,
      toolCalls: allToolCalls
    })
  }

  return {
    assistantMessage,
    candidates,
    confirmations,
    toolCalls: allToolCalls
  }
}
