import { ipcMain } from '../../security/ipc.js'
import { nativeText } from '../../services/uiLanguage.js'

/**
 * 沿用安全 IPC 注册入口，发送方与 JSON 参数检查在业务契约之前执行。
 * @template {import('../../../shared/ipc/contracts/install-writes.js').InstallWriteChannel} C
 * @param {C} channel
 * @param {(event: Electron.IpcMainInvokeEvent, payload: import('../../../shared/ipc/contracts/install-writes.js').InstallWritePayload<C>) => unknown} write
 */
export function handleInstallWrite(channel, write) {
  let handle
  ipcMain.handle(channel, async (event, ...args) => {
    if (!handle) {
      const { installWriteContracts, createInstallWriteHandler } =
        await import('../../../shared/ipc/contracts/install-writes.js')
      handle = createInstallWriteHandler(installWriteContracts[channel], write, nativeText, (error) => {
        const sqliteCode = String(error?.code ?? '')
        console.error('[Install IPC]', channel, /^SQLITE_[A-Z_]+$/.test(sqliteCode) ? sqliteCode : 'write_failed')
      })
    }
    return handle(event, ...args)
  })
}
