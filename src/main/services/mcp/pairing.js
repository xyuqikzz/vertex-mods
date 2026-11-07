import { randomInt } from 'node:crypto'
import { fail } from './store.js'
import { mcpText } from '../../../shared/mcp/messages.js'

// 一次性配对码：用户把一段话发给智能体，智能体在本机执行一条命令向 Vertex 领取令牌或让 Vertex 写好配置。
// 配对码只在内存里，10 分钟有效、只能用一次；令牌不出现在聊天内容里。
export const PAIR_TTL = 10 * 60 * 1000
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const FAILURE_WINDOW = 10 * 60 * 1000
const FAILURE_LIMIT = 10
export const PAIR_CLIENTS = ['claude-code', 'codex', 'cursor', 'vscode', 'other']

const newCode = () => {
  const chars = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)])
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`
}

export function createPairing({ store, invalidate = () => {}, install, changed = () => {} }) {
  const codes = new Map()
  let failures = []
  const sweep = () => {
    const now = Date.now()
    for (const [code, entry] of codes) if (entry.expiresAt <= now) codes.delete(code)
    failures = failures.filter((at) => now - at < FAILURE_WINDOW)
  }
  return {
    // token：新建连接时已经生成的令牌；不传时在领取那一刻轮换出新令牌（用于已有连接重新接入）。
    issue({ clientId, clientType, token = '' }) {
      sweep()
      if (!PAIR_CLIENTS.includes(clientType)) throw fail('invalid_arguments')
      const client = store.client(clientId)
      if (!client || client.revoked) throw fail('reference_not_found')
      for (const [code, entry] of codes) if (entry.clientId === clientId) codes.delete(code)
      let code = newCode()
      while (codes.has(code)) code = newCode()
      const expiresAt = Date.now() + PAIR_TTL
      codes.set(code, { clientId, clientType, token, expiresAt })
      return { code, expiresAt }
    },
    cancel(clientId) {
      for (const [code, entry] of codes) if (entry.clientId === clientId) codes.delete(code)
    },
    // 返回 { contentType, body }；失败抛出带 code 的错误。
    async redeem(rawCode, { url }) {
      sweep()
      if (failures.length >= FAILURE_LIMIT) throw fail('limit_reached')
      const code = String(rawCode || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .replace(/^(.{4})(.{4})$/, '$1-$2')
      const entry = codes.get(code)
      if (!entry) {
        failures.push(Date.now())
        throw fail('pairing_invalid')
      }
      codes.delete(code)
      const client = store.client(entry.clientId)
      if (!client || client.revoked) throw fail('pairing_invalid')
      let token = entry.token
      if (!token) {
        token = store.rotate(entry.clientId).token
        invalidate(entry.clientId)
      }
      const header = `Bearer ${token}`
      let result
      if (entry.clientType === 'claude-code') {
        // 命令里用 $(...) 接收，令牌直接交给 claude mcp add，不会显示在终端或对话里。
        result = { contentType: 'text/plain; charset=utf-8', body: token, written: '' }
      } else if (entry.clientType === 'other') {
        result = {
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ type: 'http', url, headers: { Authorization: header } }),
          written: ''
        }
      } else {
        let written
        try {
          written = await install(entry.clientType, { url, header })
        } catch (error) {
          store.markPaired(entry.clientId, {
            clientType: entry.clientType,
            error: error?.code || 'client_config_unreadable'
          })
          changed()
          throw error
        }
        result = {
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({
            ok: true,
            file: written,
            message: mcpText(client.locale, 'pairing.written', {
              file: written,
              client: mcpText(client.locale, `wizard.clients.${entry.clientType}`)
            })
          }),
          written
        }
      }
      store.markPaired(entry.clientId, { clientType: entry.clientType, file: result.written })
      changed()
      return result
    }
  }
}
