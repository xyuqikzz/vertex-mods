import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { McpServer, SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/server'
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node'
import { publicTool } from './catalog.js'
import { fail } from './store.js'
import { mcpText, mcpMessages } from '../../../shared/mcp/messages.js'

const MAX_BODY = 128 * 1024
export function normalizeMcpError(error) {
  if (error?.name === 'ZodError') return 'invalid_arguments'
  return Object.hasOwn(mcpMessages['en-US'].errors, error?.code || '')
    ? error.code
    : 'internal_error'
}
// 活动记录里的一句摘要：只取搜索词和模组 ID，不记录其他参数。
function auditDetail(toolId, args = {}) {
  if (toolId === 'mod_search') return String(args.keyword || '')
  if (['mod_detail', 'location_hints'].includes(toolId)) return String(args.modId || '')
  return ''
}
const PROMPTS = {
  find_mods: ['query'],
  install_mod: ['install'],
  write_install_rule: ['rules'],
  diagnose_install: ['query']
}
const promptArgs = z.object({
  game: z.string().max(80).optional(),
  request: z.string().max(400).optional()
})
function registerPrompts(mcp, client) {
  for (const [id, needs] of Object.entries(PROMPTS)) {
    if (!needs.every((need) => need === 'query' || client.capabilities?.[need])) continue
    mcp.registerPrompt(
      id,
      {
        title: mcpText(client.locale, `prompts.${id}.title`),
        description: mcpText(client.locale, `prompts.${id}.description`),
        argsSchema: promptArgs
      },
      ({ game = '', request = '' } = {}) => ({
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: mcpText(client.locale, `prompts.${id}.text`, {
                game: game || mcpText(client.locale, 'prompts.anyGame'),
                request: request || mcpText(client.locale, 'prompts.noRequest')
              })
            }
          }
        ]
      })
    )
  }
}
function depthCheck(value, depth = 0) {
  if (depth > 16) throw fail('invalid_arguments')
  if (!value || typeof value !== 'object') return
  for (const [key, entry] of Object.entries(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw fail('invalid_arguments')
    depthCheck(entry, depth + 1)
  }
}
export function createMcpHttpService({ runtime, store, pairing = null, onState = () => {} }) {
  let server = null
  let state = { status: 'stopped', errorCode: '', port: store.config().port }
  let transition = Promise.resolve()
  const active = new Map()
  const rates = new Map()
  const transports = new Set()
  const setState = (value) => {
    state = { ...state, ...value }
    onState()
  }
  const audit = (value) => {
    try {
      store.audit(value)
    } catch {
      setState({ auditError: true, errorCode: 'internal_error' })
    }
  }
  const reject = (res, status, code) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ error: code }))
  }
  async function handle(req, res) {
    const requestId = randomUUID()
    const started = Date.now()
    let client
    let mcp
    let transport
    let counted = false
    try {
      const pairMatch = String(req.url || '').match(/^\/pair\/([A-Za-z0-9-]{4,20})$/)
      if (req.url !== '/mcp' && !pairMatch) return reject(res, 404, 'not_found')
      if (!['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress))
        return reject(res, 403, 'permission_denied')
      // 只接受本机地址作为 Host / Origin，防止 DNS 重绑定把网页请求转到本机服务。
      const hosts = [`127.0.0.1:${state.port}`, `localhost:${state.port}`]
      if (
        !hosts.includes(req.headers.host) ||
        (req.headers.origin && !hosts.map((host) => `http://${host}`).includes(req.headers.origin))
      )
        return reject(res, 403, 'permission_denied')
      if (pairMatch) {
        // 配对不需要令牌，只接受 POST；配对码一次性、10 分钟有效，失败次数过多会暂停配对。
        if (req.method !== 'POST' || !pairing) return reject(res, 405, 'invalid_arguments')
        try {
          const result = await pairing.redeem(pairMatch[1], {
            url: `http://127.0.0.1:${state.port}/mcp`
          })
          audit({ requestId, tool: 'pair', status: 'succeeded', durationMs: Date.now() - started })
          res.writeHead(200, { 'Content-Type': result.contentType, 'Cache-Control': 'no-store' })
          res.end(result.body)
        } catch (error) {
          const code = Object.hasOwn(mcpMessages['en-US'].errors, error?.code || '')
            ? error.code
            : 'internal_error'
          audit({
            requestId,
            tool: 'pair',
            status: 'denied',
            code,
            durationMs: Date.now() - started
          })
          res.writeHead(code === 'pairing_invalid' ? 404 : code === 'limit_reached' ? 429 : 500, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
          })
          res.end(JSON.stringify({ error: code, message: mcpText('en-US', `errors.${code}`) }))
        }
        return
      }
      if (!String(req.headers.authorization || '').startsWith('Bearer '))
        throw fail('invalid_token')
      client = store.authenticate(req.headers.authorization.slice(7))
      const count = active.get(client.id) || 0
      const rate = rates.get(client.id) || { start: Date.now(), count: 0 }
      if (Date.now() - rate.start > 60000) {
        rate.start = Date.now()
        rate.count = 0
      }
      if (count >= 4 || ++rate.count > 120) return reject(res, 429, 'limit_reached')
      rates.set(client.id, rate)
      active.set(client.id, count + 1)
      counted = true
      let body
      if (req.method === 'POST') {
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
          return reject(res, 415, 'invalid_arguments')
        const chunks = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size > MAX_BODY) {
            reject(res, 413, 'invalid_arguments')
            return
          }
          chunks.push(chunk)
        }
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          throw fail('invalid_arguments')
        }
        depthCheck(body)
        const initialize = Array.isArray(body) ? body.find((m) => m?.method === 'initialize') : body
        if (initialize?.method === 'initialize')
          store.recordClientInfo(client.id, {
            ...(initialize.params?.clientInfo || {}),
            protocolVersion: initialize.params?.protocolVersion
          })
      }
      mcp = new McpServer(
        { name: 'vertex', version: '1.0.0' },
        {
          instructions: mcpText(client.locale, 'instructions')
        }
      )
      registerPrompts(mcp, store.client(client.id) || client)
      for (const definition of runtime.catalog(client)) {
        mcp.registerTool(
          `vertex_${definition.id}`,
          publicTool(definition, client.locale),
          async (args) => {
            let result
            let code = ''
            try {
              result = await runtime.call(client, definition.id, args, { requestId })
              if (JSON.stringify(result).length > 128 * 1024) throw fail('limit_reached')
            } catch (error) {
              code = normalizeMcpError(error)
              result = {
                status: 'error',
                data: {},
                errorCode: code,
                messageKey: `mcp.errors.${code}`
              }
            }
            const structuredContent = { apiVersion: '2', requestId, ...result }
            audit({
              principalId: client.id,
              requestId,
              operationId: result.data?.operationId || '',
              workspaceRef: args.workspaceRef || result.data?.workspaceRef,
              gameId: runtime.workspaceGame(args.workspaceRef) || result.data?.gameId,
              detail: auditDetail(definition.id, args),
              tool: definition.id,
              status: result.status,
              code,
              durationMs: Date.now() - started
            })
            return {
              content: [
                {
                  type: 'text',
                  text: code
                    ? `${mcpText(client.locale, `errors.${code}`)} (${requestId})`
                    : JSON.stringify(structuredContent)
                }
              ],
              structuredContent,
              isError: Boolean(code)
            }
          }
        )
      }
      transport = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true
      })
      transports.add(transport)
      await mcp.connect(transport)
      res.on('close', () => {
        void mcp.close().catch(() => {})
      })
      await transport.handleRequest(req, res, body)
    } catch (error) {
      const code = normalizeMcpError(error)
      audit({
        principalId: client?.id,
        requestId,
        status: 'denied',
        code,
        durationMs: Date.now() - started
      })
      if (!res.headersSent)
        reject(res, code === 'invalid_token' ? 401 : code === 'invalid_arguments' ? 400 : 500, code)
      else res.end()
    } finally {
      if (counted) active.set(client.id, Math.max(0, (active.get(client.id) || 1) - 1))
      if (transport) transports.delete(transport)
    }
  }
  const stop = async () => {
    let errorCode = ''
    try {
      runtime.invalidate()
    } catch {
      errorCode = 'internal_error'
    }
    if (server) {
      const previous = server
      server = null
      await Promise.allSettled([...transports].map((transport) => transport.close()))
      await new Promise((resolve) => {
        previous.close(resolve)
        previous.closeAllConnections()
      })
    }
    setState({ status: errorCode ? 'failed' : 'stopped', errorCode })
  }
  return {
    state: () => ({
      ...state,
      address: `http://127.0.0.1:${state.port}/mcp`,
      protocolVersions: SUPPORTED_PROTOCOL_VERSIONS
    }),
    apply(config) {
      const apply = async () => {
        if (server && state.status === 'running' && config.enabled && config.port === state.port)
          return
        await stop()
        setState({ port: config.port })
        if (!config.enabled) return
        const next = http.createServer(
          { requestTimeout: 30000, headersTimeout: 10000, maxHeaderSize: 8192 },
          (req, res) => {
            void handle(req, res)
          }
        )
        next.timeout = 60000
        server = next
        try {
          await new Promise((resolve, rejectListen) => {
            next.once('error', rejectListen)
            next.listen(config.port, '127.0.0.1', resolve)
          })
          setState({ status: 'running', errorCode: '' })
        } catch (error) {
          server = null
          next.close()
          setState({
            status: 'failed',
            errorCode: error.code === 'EADDRINUSE' ? 'address_in_use' : 'internal_error'
          })
        }
      }
      transition = transition.then(apply, apply)
      return transition
    },
    stop() {
      transition = transition.then(stop, stop)
      return transition
    }
  }
}
