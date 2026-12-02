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
let openRequest = 0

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
  timer = setTimeout(async () => {
    if (inflight) await inflight
    await refreshMcpState()
  }, 250)
}

export function startMcpState() {
  if (started) return
  started = true
  ipcRenderer.on('mcp:changed', scheduleRefresh)
  ipcRenderer.on('mcp:profile-registry', async (_event, request) => {
    let reply
    try {
      const { handleProfileRegistryRequest } = await import('./profile-registry.js')
      reply = handleProfileRegistryRequest(request)
    } catch { reply = {success:false,errorCode:'profile_unavailable'} }
    await mcpRequest({action:'profileRegistryReply', id:request.id, ...reply})
  })
  ipcRenderer.on('mcp:open-approvals', (_event, payload = {}) =>
    openMcpApprovals(String(payload?.id || ''))
  )
  void refreshMcpState()
}

export async function openMcpApprovals(id = '') {
  const request = ++openRequest
  const hasRequest = () => mcpState.snapshot?.pending?.some(entry => entry.id === id)
  // 通知可能先于新快照到达。等待读取再打开，避免空队列把本次通知关闭。
  if (id && !hasRequest()) {
    if (inflight) await inflight
    if (!hasRequest()) await refreshMcpState()
  }
  if (request !== openRequest) return
  mcpState.focusId = id
  mcpState.approvalsOpen = true
}
