// 外部智能体 / MCP 界面共用的纯函数：客户端配置片段、活动分组、规则差异等。不含界面文案。

export const MCP_CLIENTS = ['claude-code', 'codex', 'cursor', 'vscode', 'other']
export const ONLINE_WINDOW = 2 * 60 * 1000

// 连接向导第 3 步：按客户端生成可直接复制的配置。令牌只出现在这里。
export function clientSnippets(client, url, token) {
  const header = `Bearer ${token}`
  if (client === 'claude-code')
    return [
      {
        kind: 'command',
        labelKey: 'mcp.wizard.runCommand',
        noteKey: 'mcp.wizard.claudeNote',
        text: `claude mcp add --transport http vertex ${url} --scope user --header "Authorization: ${header}"`
      }
    ]
  if (client === 'codex')
    return [
      {
        kind: 'toml',
        labelKey: 'mcp.wizard.codexConfig',
        text: `[mcp_servers.vertex]\nurl = "${url}"\nbearer_token_env_var = "VERTEX_MCP_TOKEN"`
      },
      {
        kind: 'command',
        labelKey: 'mcp.wizard.codexEnv',
        text: `setx VERTEX_MCP_TOKEN "${token}"`
      }
    ]
  if (client === 'cursor')
    return [
      {
        kind: 'json',
        labelKey: 'mcp.wizard.jsonConfig',
        labelParams: { file: '~/.cursor/mcp.json' },
        noteKey: 'mcp.wizard.docsNote',
        text: JSON.stringify(
          { mcpServers: { vertex: { url, headers: { Authorization: header } } } },
          null,
          2
        )
      }
    ]
  if (client === 'vscode')
    return [
      {
        kind: 'json',
        labelKey: 'mcp.wizard.jsonConfig',
        labelParams: { file: '.vscode/mcp.json' },
        noteKey: 'mcp.wizard.docsNote',
        text: JSON.stringify(
          { servers: { vertex: { type: 'http', url, headers: { Authorization: header } } } },
          null,
          2
        )
      }
    ]
  return [
    {
      kind: 'plain',
      labelKey: 'mcp.wizard.otherNote',
      noteKey: 'mcp.wizard.docsNote',
      text: `${url}\nAuthorization: ${header}`
    }
  ]
}

// 来源名是品牌名，不翻译。
const SOURCE_LABELS = {
  nexus: 'Nexus Mods',
  modio: 'mod.io',
  thunderstore: 'Thunderstore',
  ficsit: 'ficsit.app',
  vamhub: 'VaM Hub'
}
export const sourceLabel = (source) => SOURCE_LABELS[source] || String(source || '')

// 发给智能体执行的命令。Windows 上统一用 curl.exe（PowerShell 和 Git Bash 都可用）。
// Claude Code 在 bash 里执行：令牌经 $(...) 直接交给 claude mcp add，不会打印出来。
// 其余客户端由 Vertex 在领取时写入配置；“其他客户端”返回地址和请求头。
export function agentCommand(client, base, code) {
  const pair = `curl.exe -fsS -X POST ${base}/pair/${code}`
  if (client === 'claude-code')
    return [
      `T=$(${pair}) && {`,
      '  claude mcp remove vertex --scope user >/dev/null 2>&1',
      `  claude mcp add --transport http vertex ${base}/mcp --scope user --header "Authorization: Bearer $T"`,
      '}'
    ].join('\n')
  return pair
}

const CONFIG_LABELS = {
  codex: '~/.codex/config.toml',
  cursor: '~/.cursor/mcp.json',
  vscode: '%APPDATA%/Code/User/mcp.json'
}
export const clientConfigLabel = (client) => CONFIG_LABELS[client] || ''

export function initials(name = '') {
  const text = String(name).trim()
  if (!text) return '?'
  const words = text.split(/[\s_-]+/).filter(Boolean)
  return (words.length > 1 ? words[0][0] + words[1][0] : text.slice(0, 2)).toUpperCase()
}

export function isOnline(client, now = Date.now()) {
  return Boolean(client?.lastUsed && now - client.lastUsed < ONLINE_WINDOW)
}

export function formatRelative(at, locale, now = Date.now()) {
  if (!at) return ''
  const seconds = Math.round((at - now) / 1000)
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const abs = Math.abs(seconds)
  if (abs < 60) return format.format(seconds, 'second')
  if (abs < 3600) return format.format(Math.round(seconds / 60), 'minute')
  if (abs < 86400) return format.format(Math.round(seconds / 3600), 'hour')
  return format.format(Math.round(seconds / 86400), 'day')
}

export function formatClock(at, locale) {
  if (!at) return ''
  return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(
    new Date(at)
  )
}

export function formatDateTime(at, locale) {
  if (!at) return ''
  return new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(
    new Date(at)
  )
}

export function formatCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return `${minutes}:${seconds}`
}

export function formatBytes(size, locale) {
  const value = Number(size) || 0
  if (!value) return ''
  const units = ['B', 'KB', 'MB', 'GB']
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)))
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: index ? 1 : 0 }).format(
    value / 1024 ** index
  )} ${units[index]}`
}

// 审计里的结果：成功、被拒（未授权等）或失败。
export function logResult(log) {
  if (log.status === 'denied') return 'denied'
  if (log.code || log.status === 'error') return 'error'
  return 'ok'
}

// 活动记录按会话分组：同一连接同一会话的调用连成一组，按最近时间倒序。
export function groupActivity(logs = [], operations = [], limit = 5) {
  const groups = new Map()
  for (const log of logs) {
    const key = `${log.principalId}:${log.workspaceRef || log.requestId}`
    if (!groups.has(key))
      groups.set(key, {
        key,
        principalId: log.principalId,
        workspaceRef: log.workspaceRef,
        gameId: log.gameId || 0,
        start: log.at,
        end: log.at,
        entries: [],
        failed: 0
      })
    const group = groups.get(key)
    group.entries.push(log)
    group.start = Math.min(group.start, log.at)
    group.end = Math.max(group.end, log.at)
    if (!group.gameId && log.gameId) group.gameId = log.gameId
    if (logResult(log) !== 'ok') group.failed++
  }
  const byOperation = new Map(operations.map((op) => [op.id, op]))
  return [...groups.values()]
    .sort((a, b) => b.end - a.end)
    .slice(0, limit)
    .map((group) => ({
      ...group,
      entries: group.entries
        .sort((a, b) => a.at - b.at)
        .map((entry) => ({ ...entry, operation: byOperation.get(entry.operationId) || null }))
    }))
}

// 规则 JSON 行级差异（最长公共子序列）。超过上限时退化为整段替换，避免卡住界面。
export function diffLines(before = '', after = '', limit = 2500) {
  const a = String(before || '').split('\n')
  const b = String(after || '').split('\n')
  if (!before) return b.map((text) => ({ type: 'add', text }))
  if (a.length > limit || b.length > limit)
    return [
      ...a.map((text) => ({ type: 'remove', text })),
      ...b.map((text) => ({ type: 'add', text }))
    ]
  const rows = a.length + 1
  const cols = b.length + 1
  const table = new Uint32Array(rows * cols)
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i * cols + j] =
        a[i] === b[j]
          ? table[(i + 1) * cols + j + 1] + 1
          : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1])
  const result = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      result.push({ type: 'same', text: a[i] })
      i++
      j++
    } else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) {
      result.push({ type: 'remove', text: a[i++] })
    } else result.push({ type: 'add', text: b[j++] })
  }
  while (i < a.length) result.push({ type: 'remove', text: a[i++] })
  while (j < b.length) result.push({ type: 'add', text: b[j++] })
  return result
}

// 只保留变更附近 3 行上下文，其余折叠成“…”。
export function collapseDiff(lines, context = 3) {
  const keep = new Array(lines.length).fill(false)
  lines.forEach((line, index) => {
    if (line.type === 'same') return
    for (
      let k = Math.max(0, index - context);
      k <= Math.min(lines.length - 1, index + context);
      k++
    )
      keep[k] = true
  })
  const result = []
  let skipped = 0
  lines.forEach((line, index) => {
    if (keep[index]) {
      if (skipped) result.push({ type: 'skip', count: skipped })
      skipped = 0
      result.push(line)
    } else skipped++
  })
  if (skipped) result.push({ type: 'skip', count: skipped })
  return result
}

// 预演结果里可能的映射字段名不统一，这里统一成 [包内路径, 目标路径, 是否匹配]。
export function previewMappings(sample) {
  if (!sample || typeof sample !== 'object') return []
  const list =
    sample.mappings ||
    sample.fileMappings ||
    sample.mapping ||
    sample.results ||
    sample.matches ||
    []
  if (!Array.isArray(list)) return []
  return list.slice(0, 100).map((item) => ({
    from: String(
      item.sourceRelativePath ||
        item.source ||
        item.from ||
        item.packagePath ||
        item.relativePath ||
        ''
    ),
    to: String(item.targetRelativePath || item.target || item.to || item.targetPath || ''),
    matched:
      item.matched !== false &&
      Boolean(item.targetRelativePath || item.target || item.to || item.targetPath)
  }))
}

// 复制到剪贴板；剪贴板 API 不可用时退回到选区复制。返回是否成功。
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    area.remove()
    return ok
  }
}
