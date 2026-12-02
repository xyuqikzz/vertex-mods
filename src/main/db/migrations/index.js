import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { adoptLegacyDatabase } from './002-legacy-baseline.js'
import { migrateLocalAiTranslationCacheToStableKey } from './003-translation-cache.js'

// 0、1 已被旧客户端使用。历史字符串仅用来识别未知的较新数据库。
const migrations = [
  { version: 2, apply: adoptLegacyDatabase },
  { version: 3, apply: migrateLocalAiTranslationCacheToStableKey }
]
const latest = migrations.at(-1).version
const versionOf = (db) => db.pragma('user_version', { simple: true })

function checkSupported(database, current) {
  if (current < 0 || current > latest) throw new Error('database_version_unsupported')
  if (current > 1 || !database.tableExists('app_config')) return
  const columns = database
    .all("SELECT name FROM pragma_table_info('app_config')")
    .map((row) => row.name)
  if (!columns.includes('config_key') || !columns.includes('config_value')) return
  const row = database.get("SELECT config_value FROM app_config WHERE config_key='db_version'")
  const value = String(row?.config_value ?? '').trim()
  if (!value) return
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+][0-9a-z.-]+)?$/i.exec(value)
  if (!match) throw new Error('database_version_unsupported')
  const [major, minor, patch] = match.slice(1).map((part) => Number(part || 0))
  if (major > 2 || (major === 2 && (minor > 3 || (minor === 3 && patch > 1)))) {
    throw new Error('database_version_unsupported')
  }
}

async function backupBeforeUpgrade(database, version) {
  if (
    database.db.memory ||
    !database.get(
      "SELECT 1 FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 1"
    )
  )
    return null
  const folder = path.join(path.dirname(database.dbPath), 'db-backup')
  await fs.mkdir(folder, { recursive: true })
  const name = path.basename(database.dbPath) + '.v' + version + '.' + randomUUID()
  const temporary = path.join(folder, name + '.tmp')
  const destination = path.join(folder, name + '.bak')
  try {
    await database.backup(temporary)
    const copy = new Database(temporary, { readonly: true, fileMustExist: true })
    try {
      if (copy.pragma('quick_check', { simple: true }) !== 'ok')
        throw new Error('database_backup_invalid')
    } finally {
      copy.close()
    }
    await fs.rename(temporary, destination)
    return destination
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

export async function migrateDatabase(database) {
  const db = database.db
  const initial = versionOf(db)
  checkSupported(database, initial)
  if (initial === latest) return { version: initial, backupPath: null }
  const backupPath = await backupBeforeUpgrade(database, initial)
  for (const migration of migrations) {
    if (initial >= migration.version) continue
    // 重建历史表时保留其他表的外键引用和视图，在同一事务提交前检查完整性。
    const rebuild = migration.version === 2
    const foreignKeys = db.pragma('foreign_keys', { simple: true })
    const legacyAlter = db.pragma('legacy_alter_table', { simple: true })
    try {
      if (rebuild) {
        db.pragma('foreign_keys = OFF')
        db.pragma('legacy_alter_table = ON')
      }
      db.transaction(() => {
        const current = versionOf(db)
        checkSupported(database, current)
        if (current >= migration.version) return
        migration.apply(database)
        if (rebuild && db.prepare('PRAGMA foreign_key_check').get())
          throw new Error('database_foreign_key_check_failed')
        db.pragma(`user_version = ${migration.version}`)
      }).immediate()
    } finally {
      if (rebuild) {
        db.pragma(`legacy_alter_table = ${legacyAlter}`)
        db.pragma(`foreign_keys = ${foreignKeys}`)
      }
      database.clearStatementCache()
    }
  }
  return { version: versionOf(db), backupPath }
}
