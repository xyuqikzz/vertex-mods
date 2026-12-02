import { randomUUID } from 'node:crypto'
import { fail } from './store.js'

// Profile 注册表沿用主窗口的本地存储。请求只往主窗口发，回执经 mcp:manage 的发送方检查。
export function createProfileRegistryBridge(mainWindow) {
  const pending = new Map()
  return {
    request(game, change) {
      const win = mainWindow()
      if (!win || win.isDestroyed()) return Promise.reject(fail('profile_unavailable'))
      const id = randomUUID()
      const source = String(game.source || '').toLowerCase()
      const identifiers = [
        ...new Set(
          (source === 'ficsit'
            ? [game.app_id, game.source_id, game.source_slug]
            : source === 'modio'
              ? [game.source_id, game.source_slug, game.app_id]
              : [game.source_slug, game.source_id, game.app_id]
          )
            .filter((v) => v && String(v) !== '0')
            .map(String)
        )
      ]
      if (!identifiers.length) return Promise.reject(fail('profile_unavailable'))
      return new Promise((resolve, reject) => {
        const complete = (reply) => {
          clearTimeout(timer)
          pending.delete(id)
          if (!reply?.success)
            return reject(
              fail(reply?.errorCode === 'plan_changed' ? 'plan_changed' : 'profile_unavailable')
            )
          resolve(reply.registry)
        }
        const timer = setTimeout(() => complete(null), 5000)
        pending.set(id, complete)
        try {
          win.webContents.send('mcp:profile-registry', {
            id,
            source,
            identifiers,
            change,
            expiresAt: Date.now() + 4800
          })
        } catch {
          complete(null)
        }
      })
    },
    reply(payload) {
      pending.get(payload.id)?.(payload)
    }
  }
}
