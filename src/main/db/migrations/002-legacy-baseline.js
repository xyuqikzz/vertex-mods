import Database from 'better-sqlite3'
import BASELINE_SQL from '../../../../init.sql?raw'
import { backfillModDeploymentFields } from './legacy-deployment-data.js'
import { migrateDeploymentOwnerPaths } from './deploymentLedgerSchema.js'
import { backfillDownloadSources } from './downloadRecordSchema.js'

const quote = (name) => '"' + name.replaceAll('"', '""') + '"'

function columnDefinition(table, column) {
  if (column.pk) throw new Error(`旧表缺少主键： ${table}.${column.name}`)
  const parts = [quote(column.name), column.type]
  if (column.notnull) parts.push('NOT NULL')
  if (column.dflt_value !== null) parts.push('DEFAULT', column.dflt_value)
  if (table === 'mods' && column.name === 'endpoint_type')
    parts.push('CHECK (endpoint_type IN (0, 1))')
  return parts.join(' ')
}

// SQLite 仅允许在空表上添加 CURRENT_TIMESTAMP 默认值。保留原表扩展列、约束、索引和触发器。
function extendThroughCopy(db, table, existing, definitions) {
  const quoted = quote(table)
  const replacement = quote('vertex_migration_' + table)
  const original = db
    .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?")
    .get(table).sql
  const extra = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE tbl_name=? AND type IN ('index','trigger') AND sql IS NOT NULL"
    )
    .all(table)
  const sequence =
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").get() &&
    db.prepare('SELECT seq FROM sqlite_sequence WHERE name=?').get(table)
  db.exec('CREATE TABLE ' + replacement + ' ' + original.slice(original.indexOf('(')))
  for (const definition of definitions)
    db.exec(`ALTER TABLE ${replacement} ADD COLUMN ${definition}`)
  const names = existing.map(({ name }) => quote(name)).join(', ')
  db.exec(`INSERT INTO ${replacement} (${names}) SELECT ${names} FROM ${quoted}`)
  db.exec(`DROP TABLE ${quoted}`)
  db.exec(`ALTER TABLE ${replacement} RENAME TO ${quoted}`)
  for (const { sql } of extra) db.exec(sql)
  if (sequence)
    db.prepare('UPDATE sqlite_sequence SET seq=max(seq, ?) WHERE name=?').run(sequence.seq, table)
}

function repairTable(db, baseline, { name, sql }) {
  const existing = db.prepare('SELECT * FROM pragma_table_info(?)').all(name)
  if (!existing.length) {
    db.exec(sql)
    return
  }
  const present = new Set(existing.map((column) => column.name.toLowerCase()))
  const missing = baseline
    .prepare('SELECT * FROM pragma_table_info(?)')
    .all(name)
    .filter((column) => !present.has(column.name.toLowerCase()))
  // 归属表的旧相对路径唯一约束与绝对路径身份必须由账本迁移一起转换。
  const additions = missing.filter(
    (column) => !(name === 'mod_file_owners' && column.name === 'target_path_key')
  )
  const definitions = additions.map((column) => columnDefinition(name, column))
  if (additions.some((column) => /^CURRENT_(DATE|TIME|TIMESTAMP)$/i.test(column.dflt_value))) {
    extendThroughCopy(db, name, existing, definitions)
  } else {
    for (const definition of definitions)
      db.exec(`ALTER TABLE ${quote(name)} ADD COLUMN ${definition}`)
  }
}

function uniqueKeys(db, name) {
  return db
    .prepare('SELECT name, origin FROM pragma_index_list(?) WHERE "unique"=1 AND partial=0')
    .all(name)
    .map((index) => ({
      origin: index.origin,
      columns: db
        .prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno')
        .all(index.name)
        .map((column) => column.name)
    }))
}

function restoreUniqueKeys(db, baseline, table) {
  const existing = uniqueKeys(db, table)
  for (const key of uniqueKeys(baseline, table)) {
    if (
      key.origin !== 'u' ||
      existing.some((index) => JSON.stringify(index.columns) === JSON.stringify(key.columns))
    )
      continue
    const index = quote('vertex_v2_' + table + '_' + key.columns.join('_'))
    db.exec(
      `CREATE UNIQUE INDEX ${index} ON ${quote(table)} (${key.columns.map(quote).join(', ')})`
    )
  }
}

export function adoptLegacyDatabase(database) {
  const db = database.db
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 1"
      )
      .get()
  ) {
    db.exec(BASELINE_SQL)
    return
  }

  // 由 SQLite 解析同一份基线，先补表和列，再建索引，不自行切分 SQL。
  const baseline = new Database(':memory:')
  try {
    baseline.exec(BASELINE_SQL)
    const tables = baseline
      .prepare(
        "SELECT name, sql FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid"
      )
      .all()
    for (const table of tables) repairTable(db, baseline, table)
    backfillModDeploymentFields(database)
    migrateDeploymentOwnerPaths(database)
    backfillDownloadSources(database)
    for (const table of tables) restoreUniqueKeys(db, baseline, table.name)
    const indexes = baseline
      .prepare(
        "SELECT name, tbl_name, sql FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL"
      )
      .all()
    const readIndex = db.prepare(
      "SELECT tbl_name, sql FROM sqlite_schema WHERE type='index' AND name=?"
    )
    for (const { name, tbl_name: table, sql } of indexes) {
      const current = readIndex.get(name)
      if (current && current.tbl_name !== table) throw new Error(`索引已属于其他表： ${name}`)
      if (current?.sql === sql) continue
      if (current) db.exec('DROP INDEX ' + quote(name))
      db.exec(sql)
    }
  } finally {
    baseline.close()
  }
}
