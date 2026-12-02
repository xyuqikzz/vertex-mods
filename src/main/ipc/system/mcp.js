import {
  bindLocalRecovery,
  createLocalRecoveryDrafts
} from '../../services/mcp/localRecoveryDrafts.js'
import { createProfileRegistryBridge } from '../../services/mcp/profileRegistryBridge.js'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app, BrowserWindow, dialog, Notification } from 'electron'
import { ipcMain } from '../../security/ipc.js'
import { assertTrustedSender } from '../../security/windows.js'
import { accountVault } from '../../security/accounts.js'
import db from '../../db/dbInstance.js'
import { createMcpStore, digest } from '../../services/mcp/store.js'
import { createMcpRuntime } from '../../services/mcp/runtime.js'
import { mcpBackend } from '../../services/mcp/backend.js'
import { createMcpHttpService, normalizeMcpError } from '../../services/mcp/server.js'
import { createPairing } from '../../services/mcp/pairing.js'
import { installClientConfig } from '../../services/mcp/clientConfig.js'
import { getMainWindow } from '../../windows/mainWindow.js'
import { getNativeLanguage } from '../../services/uiLanguage.js'
import { mcpText } from '../../../shared/mcp/messages.js'

export function registerMcpIpc() {
  try {
    return initializeMcpIpc()
  } catch {
    // MCP 的存储初始化失败不应阻断现有客户端启动。
    ipcMain.handle('mcp:manage', () => ({ success: false, errorCode: 'internal_error' }))
  }
}

// 只判断常见客户端的配置目录是否存在，不读取其中任何内容，用于连接向导里的“已安装”标记。
function detectClients() {
  const home = os.homedir()
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
  return {
    'claude-code':
      existsSync(path.join(home, '.claude.json')) || existsSync(path.join(home, '.claude')),
    codex: existsSync(path.join(home, '.codex')),
    cursor: existsSync(path.join(home, '.cursor')),
    vscode: existsSync(path.join(appData, 'Code'))
  }
}

function focusMainWindow() {
  const window = getMainWindow()
  if (!window || window.isDestroyed()) return null
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
  return window
}

function initializeMcpIpc() {
  const store = createMcpStore(db.db)
  const notified = new Set()
  // 新的待批准请求：系统通知 + 任务栏闪烁；不抢焦点。点击通知回到 Vertex 并打开审批窗。
  const announce = () => {
    const pending = store.operations().filter((op) => op.status === 'awaiting_confirmation')
    const fresh = pending.filter((op) => !notified.has(op.id))
    for (const id of [...notified]) if (!pending.some((op) => op.id === id)) notified.delete(id)
    if (!fresh.length) return
    for (const op of fresh) notified.add(op.id)
    const window = getMainWindow()
    if (window && !window.isDestroyed() && !window.isFocused()) window.flashFrame(true)
    if (!Notification.isSupported()) return
    const op = fresh[fresh.length - 1]
    const locale = getNativeLanguage()
    const name = store.client(op.principalId)?.name || 'MCP'
    const notification = new Notification({
      title: mcpText(locale, 'notify.title', { name }),
      body: mcpText(locale, `notify.${op.kind}`, {
        name: op.preview?.name || '',
        game: op.preview?.gameName || ''
      }),
      silent: false
    })
    notification.on('click', () => {
      const focused = focusMainWindow()
      focused?.webContents.send('mcp:open-approvals', { id: op.id })
    })
    notification.show()
  }
  const changed = () => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('mcp:changed')
    }
    try {
      announce()
    } catch {
      // 通知失败不影响审批本身，审批窗和设置页仍会显示待批准请求。
    }
  }
  const accountState = () => digest(accountVault.token() || 'local')
  const accountGeneration = () => accountVault.snapshot().token
  const localRecovery = createLocalRecoveryDrafts({
    store,
    backend: mcpBackend,
    accountState,
    accountGeneration,
    changed
  })
  bindLocalRecovery(localRecovery)
  const profiles = createProfileRegistryBridge(getMainWindow)
  const runtime = createMcpRuntime({
    store,
    backend: {
      ...mcpBackend,
      registry: profiles.request,
      getEvent: () => {
        const sender = getMainWindow()?.webContents
        if (!sender || sender.isDestroyed())
          throw Object.assign(new Error(), { code: 'interrupted' })
        return { sender, reply: (channel, ...args) => sender.send(channel, ...args) }
      }
    },
    // 凭据只在本机计算摘要；窗口会话代次单独失效，持久任务归属可跨重启恢复。
    accountState,
    accountGeneration,
    changed
  })
  const pairing = createPairing({
    store,
    invalidate: (id) => runtime.invalidate(id),
    install: (clientType, connection) => installClientConfig(clientType, connection),
    changed
  })
  const service = createMcpHttpService({ runtime, store, pairing, onState: changed })
  // 用户在向导里连接智能体时，服务必须开着，配对命令才能连上本机。
  const ensureService = async () => {
    const config = store.config()
    if (!config.enabled) await service.apply(store.saveConfig({ ...config, enabled: true }))
    else if (service.state().status !== 'running') await service.apply(config)
  }
  const timer = setInterval(() => {
    try {
      runtime.sweep()
    } catch {
      clearInterval(timer)
      void service.stop()
    }
  }, 15000)
  timer.unref()
  app.once('before-quit', () => {
    clearInterval(timer)
    void service.stop()
  })
  app.on('browser-window-focus', (_event, window) => {
    if (window === getMainWindow()) window.flashFrame(false)
  })
  ipcMain.handle('mcp:manage', async (event, payload = {}) => {
    try {
      // 管理与批准只在主窗口可用，助手、叠加层等不能代表用户批准。
      if (assertTrustedSender(event, 'mcp:manage') !== 'main')
        return { success: false, errorCode: 'permission_denied' }
      const action = payload.action || 'read'
      if (action === 'requestProfileRestore')
        return { success: true, operationId: await runtime.requestProfileRestore(payload.id) }
      if (action === 'profileRegistryReply') {
        profiles.reply(payload)
        return { success: true }
      }
      if (
        [
          'recoveryEvidence',
          'recoveryPanel',
          'shareRecovery',
          'revokeRecovery',
          'saveLocalRecovery'
        ].includes(action)
      ) {
        const jobId = String(payload.jobId || '').trim()
        if (!jobId || jobId.length > 160) return { success: false, errorCode: 'invalid_arguments' }
        if (action === 'shareRecovery')
          return {
            success: true,
            ...(await runtime.sharing.share(jobId, payload.clientId, payload.stamp))
          }
        if (action === 'revokeRecovery') {
          if (!runtime.sharing.panel(jobId).shares.some((g) => g.id === payload.taskRef))
            throw Object.assign(new Error(), { code: 'reference_not_found' })
          runtime.sharing.revoke(payload.taskRef)
        }
        if (action === 'recoveryEvidence') {
          const { gameId, evidence, stamp } = await mcpBackend.taskRecovery(jobId)
          return { success: true, gameId, evidence, stamp }
        }
        if (action === 'saveLocalRecovery') await localRecovery.save(jobId, payload.draftId)
        const panel = runtime.sharing.panel(jobId)
        return { success: true, ...panel, drafts: [...localRecovery.read(jobId), ...panel.drafts] }
      }
      if (action === 'configure') await service.apply(store.saveConfig(payload.config))
      else if (action === 'create') {
        const created = store.createClient(payload.client)
        await ensureService()
        const paired = payload.client?.clientType
          ? pairing.issue({
              clientId: created.client.id,
              clientType: payload.client.clientType,
              token: created.token
            })
          : null
        return { success: true, ...created, pairing: paired, service: service.state() }
      } else if (action === 'pair') {
        await ensureService()
        return {
          success: true,
          pairing: pairing.issue({ clientId: payload.id, clientType: payload.clientType }),
          service: service.state()
        }
      } else if (action === 'update') {
        store.updateClient(payload.id, payload.client)
        runtime.invalidate(payload.id)
      } else if (action === 'rotate') {
        const result = store.rotate(payload.id)
        runtime.invalidate(payload.id)
        return { success: true, ...result }
      } else if (action === 'revoke') {
        pairing.cancel(payload.id)
        store.revoke(payload.id)
        runtime.invalidate(payload.id)
      } else if (action === 'endSessions') runtime.invalidate()
      else if (action === 'detect') return { success: true, clients: detectClients() }
      else if (action === 'approve' || action === 'reject')
        return { success: true, result: await runtime.approve(payload.id, action === 'approve') }
      else if (action === 'pickArchive') {
        const parent = BrowserWindow.fromWebContents(event.sender)
        const result = await dialog.showOpenDialog(parent, {
          title: mcpText(getNativeLanguage(), 'pickArchiveTitle'),
          properties: ['openFile'],
          filters: [{ name: 'ZIP / 7z / RAR', extensions: ['zip', '7z', 'rar'] }]
        })
        if (result.canceled || !result.filePaths[0]) return { success: true, canceled: true }
        return {
          success: true,
          result: await runtime.provideArchive(payload.id, result.filePaths[0])
        }
      } else if (action !== 'read') return { success: false, errorCode: 'invalid_arguments' }
      return {
        success: true,
        config: store.config(),
        service: service.state(),
        clients: store.clients(),
        games: mcpBackend.managementGames(),
        ...runtime.manage()
      }
    } catch (error) {
      return { success: false, errorCode: normalizeMcpError(error) }
    }
  })
  // 服务失败隔离于应用启动；实际错误状态可在设置中查看。
  void service.apply(store.config())
}
