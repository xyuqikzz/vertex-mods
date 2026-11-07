import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

// 能力：查询始终可用；install = 安装模组，rules = 编写安装规则。写入始终需要在 Vertex 内批准。
export const capabilitySchema = z.object({ install: z.boolean(), rules: z.boolean() }).strict()
export const clientSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    capabilities: capabilitySchema,
    allGames: z.boolean(),
    gameIds: z.array(z.number().int().positive()).max(500),
    locale: z.enum(['zh-CN', 'en-US']),
    clientType: z.enum(['claude-code', 'codex', 'cursor', 'vscode', 'other']).optional()
  })
  .strict()
export const clientUpdateSchema = clientSchema.partial().strict()
export const configSchema = z
  .object({ enabled: z.boolean(), port: z.number().int().min(1024).max(65535) })
  .strict()
export const digest = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex')
export const fail = (code) => Object.assign(new Error(code), { code })
const parse = (row) => (row ? JSON.parse(row.value) : null)
const clip = (value, max) => String(value ?? '').slice(0, max)

// 旧版按 read / plan / install 三档授权。plan 原本不能提交安装，迁移时只保留查询，避免扩大写入面。
export function migrateClient(client) {
  if (!client || client.capabilities) return client
  const migrated = {
    ...client,
    capabilities: { install: client.level === 'install', rules: false },
    permissionsMigrated: true
  }
  delete migrated.level
  return migrated
}

// 使用现有 SQLite 连接；测试可注入隔离数据库，不加载 Electron 或真实用户数据。
export function createMcpStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_state (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mcp_clients (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mcp_operations (
      id TEXT PRIMARY KEY, principal TEXT NOT NULL, kind TEXT NOT NULL, idem TEXT NOT NULL,
      value TEXT NOT NULL, UNIQUE(principal, kind, idem));
    CREATE TABLE IF NOT EXISTS mcp_tasks (id TEXT PRIMARY KEY, principal TEXT NOT NULL, game_id INTEGER NOT NULL, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mcp_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL);
  `)
  const get = (table, id) => parse(db.prepare(`SELECT value FROM ${table} WHERE id = ?`).get(id))
  const put = (table, id, value) =>
    db
      .prepare(
        `INSERT INTO ${table}(id,value) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value`
      )
      .run(id, JSON.stringify(value))
  const list = (table) => db.prepare(`SELECT value FROM ${table}`).all().map(parse)
  const readClient = (id) => migrateClient(get('mcp_clients', id))
  const publicClient = (client) => {
    const result = { ...client }
    delete result.tokenHash
    return result
  }
  const store = {
    config: () => get('mcp_state', 'config') || { enabled: false, port: 38477 },
    saveConfig(value) {
      const config = configSchema.parse(value)
      put('mcp_state', 'config', config)
      return config
    },
    clients: () => list('mcp_clients').map(migrateClient).map(publicClient),
    client: readClient,
    createClient(input) {
      const config = clientSchema.parse(input)
      if (list('mcp_clients').filter((client) => !client.revoked).length >= 50)
        throw fail('limit_reached')
      const id = randomUUID()
      const token = `${id}.${randomBytes(32).toString('base64url')}`
      const client = {
        ...config,
        gameIds: [...new Set(config.gameIds)],
        id,
        tokenHash: digest(token),
        createdAt: Date.now(),
        lastUsed: null,
        lastClient: null,
        revoked: false,
        revision: 1
      }
      put('mcp_clients', id, client)
      return { client: publicClient(client), token }
    },
    // 修改权限后 revision + 1：已打开的会话和未执行的方案随之失效，令牌不变。
    updateClient(id, input) {
      const client = readClient(id)
      if (!client || client.revoked) throw fail('reference_not_found')
      const patch = clientUpdateSchema.parse(input)
      const next = {
        ...client,
        ...patch,
        ...(patch.gameIds ? { gameIds: [...new Set(patch.gameIds)] } : {}),
        permissionsMigrated: false,
        revision: client.revision + 1
      }
      put('mcp_clients', id, next)
      return publicClient(next)
    },
    rotate(id) {
      const client = readClient(id)
      if (!client || client.revoked) throw fail('reference_not_found')
      const token = `${id}.${randomBytes(32).toString('base64url')}`
      put('mcp_clients', id, {
        ...client,
        tokenHash: digest(token),
        lastClient: null,
        revision: client.revision + 1
      })
      return { token }
    },
    revoke(id) {
      const client = readClient(id)
      if (!client) throw fail('reference_not_found')
      put('mcp_clients', id, {
        ...client,
        revoked: true,
        tokenHash: '',
        revision: client.revision + 1
      })
    },
    authenticate(token) {
      if (typeof token !== 'string' || token.length > 160) throw fail('invalid_token')
      const client = readClient(token.split('.')[0])
      if (
        !client ||
        client.revoked ||
        !client.tokenHash ||
        !timingSafeEqual(Buffer.from(digest(token), 'hex'), Buffer.from(client.tokenHash, 'hex'))
      )
        throw fail('invalid_token')
      if (!client.lastUsed || Date.now() - client.lastUsed > 30000) {
        client.lastUsed = Date.now()
        put('mcp_clients', client.id, client)
      }
      return publicClient(client)
    },
    // 配对码已被领取：令牌交给了客户端或配置已写入，等待客户端首次连接。
    markPaired(id, { clientType = '', file = '', error = '' } = {}) {
      const client = readClient(id)
      if (!client || client.revoked) return
      put('mcp_clients', id, {
        ...client,
        ...(clientType ? { clientType } : {}),
        pairedAt: Date.now(),
        pairedFile: String(file || '').slice(0, 400),
        pairError: String(error || '').slice(0, 60)
      })
    },
    // 客户端在 initialize 时自报的名称和版本，只用于界面显示“已连接：xxx”，不参与授权。
    recordClientInfo(id, info = {}) {
      const client = readClient(id)
      if (!client || client.revoked) return
      put('mcp_clients', id, {
        ...client,
        lastUsed: Date.now(),
        lastClient: {
          name: clip(info.name, 80),
          version: clip(info.version, 40),
          protocolVersion: clip(info.protocolVersion, 20),
          at: Date.now()
        }
      })
    },
    operations: () => list('mcp_operations'),
    operation: (id) => get('mcp_operations', id),
    findOperation: (principal, kind, key) =>
      parse(
        db
          .prepare('SELECT value FROM mcp_operations WHERE principal=? AND kind=? AND idem=?')
          .get(principal, kind, key)
      ),
    addOperation(value) {
      db.prepare('INSERT INTO mcp_operations(id,principal,kind,idem,value) VALUES (?,?,?,?,?)').run(
        value.id,
        value.principalId,
        value.kind,
        value.idempotencyKey,
        JSON.stringify({ ...value, updatedAt: value.createdAt || Date.now() })
      )
      return value
    },
    updateOperation(id, patch) {
      const current = store.operation(id)
      if (!current) throw fail('reference_not_found')
      const next = { ...current, ...patch, updatedAt: Date.now() }
      db.prepare('UPDATE mcp_operations SET value=? WHERE id=?').run(JSON.stringify(next), id)
      return next
    },
    tasks: (principal, gameId) =>
      db
        .prepare('SELECT value FROM mcp_tasks WHERE principal=? AND game_id=?')
        .all(principal, gameId)
        .map(parse),
    task: (id) => get('mcp_tasks', id),
    addTask(value) {
      db.prepare(
        'INSERT INTO mcp_tasks(id,principal,game_id,value) VALUES (?,?,?,?) ON CONFLICT(id) DO NOTHING'
      ).run(value.id, value.principalId, value.gameId, JSON.stringify(value))
      return value
    },
    audit(value) {
      // 只记录调用归属、错误码和一条简短摘要（搜索词、模组 ID）；令牌、路径和来源正文不进入审计表。
      const record = {
        at: Date.now(),
        principalId: value.principalId || '',
        workspaceRef: value.workspaceRef || '',
        gameId: Number(value.gameId) || 0,
        requestId: value.requestId || '',
        operationId: value.operationId || '',
        tool: value.tool || '',
        detail: clip(value.detail, 60),
        status: value.status || '',
        code: value.code || '',
        durationMs: value.durationMs || 0
      }
      db.prepare('INSERT INTO mcp_audit(value) VALUES (?)').run(JSON.stringify(record))
      db.prepare('DELETE FROM mcp_audit WHERE id < (SELECT MAX(id)-1000 FROM mcp_audit)').run()
    },
    logs: (limit = 200) =>
      db
        .prepare('SELECT value FROM mcp_audit ORDER BY id DESC LIMIT ?')
        .all(Math.max(1, Math.min(1000, limit)))
        .map(parse)
  }
  return store
}
