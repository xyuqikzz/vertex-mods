import { reactive } from 'vue'
import ipcRenderer from '@renderer/common/ipcRenderer.js'

// 外部智能体 / MCP 的渲染进程状态：主窗口内只有一份，设置页、侧栏状态和全局审批窗共用。
// 主进程在连接、会话或待批准请求变化时发送 mcp:changed，这里合并刷新，不再定时轮询。
export const mcpState = reactive({
  snapshot: null,
  loading: false,
  errorCode: '',
  approvalsOpen: false,
  focusId: ''
})

let started = false
let timer = null
let inflight = null

export async function mcpRequest(payload) {
  const result = await ipcRenderer.invoke('mcp:manage', JSON.parse(JSON.stringify(payload)))
  if (!result?.success)
    throw Object.assign(new Error(result?.errorCode || 'internal_error'), {
      code: result?.errorCode || 'internal_error'
    })
  return result
}

export function refreshMcpState() {
  if (inflight) return inflight
  mcpState.loading = !mcpState.snapshot
  inflight = mcpRequest({ action: 'read' })
    .then((snapshot) => {
      mcpState.snapshot = snapshot
      mcpState.errorCode = ''
      return snapshot
    })
    .catch((error) => {
      mcpState.errorCode = error.code || 'internal_error'
      return null
    })
    .finally(() => {
      mcpState.loading = false
      inflight = null
    })
  return inflight
}

function scheduleRefresh() {
  clearTimeout(timer)
  timer = setTimeout(() => void refreshMcpState(), 250)
}

export function startMcpState() {
  if (started) return
  started = true
  ipcRenderer.on('mcp:changed', scheduleRefresh)
  ipcRenderer.on('mcp:open-approvals', (_event, payload = {}) =>
    openMcpApprovals(String(payload?.id || ''))
  )
  void refreshMcpState()
}

export function openMcpApprovals(id = '') {
  mcpState.focusId = id
  mcpState.approvalsOpen = true
}
