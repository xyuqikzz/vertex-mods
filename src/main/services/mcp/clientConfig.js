import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fail } from './store.js'

// 配对时由 Vertex 写入客户端的 MCP 配置（Codex / Cursor / VS Code）。
// 只增改名为 vertex 的那一项；写入前备份原文件，解析失败时不改动、让用户手动配置。
export function clientConfigPath(clientType, env = process.env, home = os.homedir()) {
  if (clientType === 'codex')
    return path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml')
  if (clientType === 'cursor') return path.join(home, '.cursor', 'mcp.json')
  if (clientType === 'vscode')
    return path.join(
      env.APPDATA || path.join(home, 'AppData', 'Roaming'),
      'Code',
      'User',
      'mcp.json'
    )
  throw fail('invalid_arguments')
}

const tomlString = (value) => JSON.stringify(String(value))

// 去掉已有的 [mcp_servers.vertex] 表及其子表，追加新的一段；其余内容原样保留。
export function mergeCodexToml(text, { url, header }) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n'
  const lines = text ? text.split(/\r?\n/) : []
  const kept = []
  let skipping = false
  for (const line of lines) {
    const table = line.match(/^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/)
    if (table) {
      const name = table[1].replace(/\s+/g, '').replace(/"vertex"/g, 'vertex')
      skipping = name === 'mcp_servers.vertex' || name.startsWith('mcp_servers.vertex.')
    }
    if (!skipping) kept.push(line)
  }
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop()
  const block = [
    '[mcp_servers.vertex]',
    `url = ${tomlString(url)}`,
    `http_headers = { "Authorization" = ${tomlString(header)} }`
  ]
  return [...kept, ...(kept.length ? [''] : []), ...block, ''].join(eol)
}

export function mergeJsonConfig(text, clientType, { url, header }) {
  let config = {}
  if (text && text.trim()) {
    try {
      config = JSON.parse(text)
    } catch {
      // 可能带注释（JSONC），不冒险改写。
      throw fail('client_config_unreadable')
    }
    if (!config || typeof config !== 'object' || Array.isArray(config))
      throw fail('client_config_unreadable')
  }
  const key = clientType === 'vscode' ? 'servers' : 'mcpServers'
  const servers = config[key] && typeof config[key] === 'object' ? config[key] : {}
  const entry =
    clientType === 'vscode'
      ? { type: 'http', url, headers: { Authorization: header } }
      : { url, headers: { Authorization: header } }
  return `${JSON.stringify({ ...config, [key]: { ...servers, vertex: entry } }, null, 2)}\n`
}

export async function installClientConfig(clientType, connection, options = {}) {
  const file = clientConfigPath(clientType, options.env, options.home)
  const exists = existsSync(file)
  const text = exists ? await readFile(file, 'utf8') : ''
  const next =
    clientType === 'codex'
      ? mergeCodexToml(text.replace(/^\uFEFF/, ''), connection)
      : mergeJsonConfig(text.replace(/^\uFEFF/, ''), clientType, connection)
  await mkdir(path.dirname(file), { recursive: true })
  if (exists) await copyFile(file, `${file}.vertex-backup`)
  // 先写临时文件再替换，避免写到一半留下损坏的配置。
  const temp = `${file}.vertex-tmp`
  await writeFile(temp, next, 'utf8')
  await rename(temp, file)
  return file
}
