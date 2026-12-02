import { toSafeNumber, toTrimmedString as toSafeText } from '../../../shared/utils/values.js'
import { resolveModDeployDomain, THUNDERSTORE_SOURCE } from '../mods/modDeployment.js'

function hasTableColumn(database, table, column) {
  return database
    .all('SELECT name FROM pragma_table_info(?)', [table])
    .some((row) => row.name === column)
}

function parseJsonObjectSafe(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value
  }

  const text = toSafeText(value)
  if (!text) {
    return {}
  }

  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function getModPriorityOrder(row = {}) {
  return toSafeNumber(row.priority_order, 0)
}

function getModInstallTimestamp(row = {}) {
  const installedAt = Date.parse(String(row.installed_at || '').trim())
  if (Number.isFinite(installedAt)) {
    return installedAt
  }
  const createdAt = Date.parse(String(row.created_at || '').trim())
  return Number.isFinite(createdAt) ? createdAt : 0
}

function hasZeroBasedContinuousPriority(rows = []) {
  const prioritySet = new Set(rows.map((row) => getModPriorityOrder(row)))
  return (
    prioritySet.size === rows.length &&
    [...prioritySet].every((value) => value >= 0) &&
    rows.every((_, index) => prioritySet.has(index))
  )
}

function copyTextColumnIfBlank(dbInstance, tableName, targetColumn, sourceColumn) {
  if (
    !hasTableColumn(dbInstance, tableName, targetColumn) ||
    !hasTableColumn(dbInstance, tableName, sourceColumn)
  ) {
    return
  }

  dbInstance.run(
    `UPDATE ${tableName}
     SET ${targetColumn} = ${sourceColumn}
     WHERE ((${targetColumn} IS NULL OR trim(${targetColumn}) = '')
       AND ${sourceColumn} IS NOT NULL
       AND trim(${sourceColumn}) <> '')`
  )
}

function copyNumberColumnIfZero(dbInstance, tableName, targetColumn, sourceColumn) {
  if (
    !hasTableColumn(dbInstance, tableName, targetColumn) ||
    !hasTableColumn(dbInstance, tableName, sourceColumn)
  ) {
    return
  }

  dbInstance.run(
    `UPDATE ${tableName}
     SET ${targetColumn} = ${sourceColumn}
     WHERE ((${targetColumn} IS NULL OR ${targetColumn} = 0)
       AND ${sourceColumn} IS NOT NULL
       AND ${sourceColumn} <> 0)`
  )
}

export function backfillModDeploymentFields(dbInstance) {
  dbInstance.run(
    "UPDATE mods SET profile_name = 'default' WHERE profile_name IS NULL OR profile_name = ''"
  )

  copyTextColumnIfBlank(dbInstance, 'mod_deploy_transactions', 'task_type', 'action_type')
  copyTextColumnIfBlank(dbInstance, 'mod_deploy_transactions', 'payload_json', 'plan_json')
  copyTextColumnIfBlank(dbInstance, 'mod_file_manifest', 'target_relative_path', 'relative_path')
  copyTextColumnIfBlank(dbInstance, 'mod_file_owners', 'target_relative_path', 'relative_path')
  copyNumberColumnIfZero(dbInstance, 'mod_file_owners', 'owner_priority_order', 'priority_order')
  copyTextColumnIfBlank(dbInstance, 'mod_backup_snapshots', 'snapshot_path', 'backup_path')

  if (hasTableColumn(dbInstance, 'mods', 'description')) {
    const descriptionBackfillRows = dbInstance.all(
      `SELECT id, description, metadata_json
       FROM mods
       WHERE description IS NULL OR trim(description) = ''`
    )

    descriptionBackfillRows.forEach((row) => {
      const metadata = parseJsonObjectSafe(row?.metadata_json)
      const description = toSafeText(
        metadata?.description ??
          metadata?.summary ??
          metadata?.shortDescription ??
          metadata?.fullDescription
      )
      if (!description) {
        return
      }

      dbInstance.run(`UPDATE mods SET description = ? WHERE id = ?`, [
        description,
        toSafeNumber(row?.id, 0)
      ])
    })
  }

  const rows = dbInstance.all(
    `SELECT id, source, endpoint_type, deploy_domain, metadata_json, profile_name
     FROM mods
     WHERE lower(source) <> ?
       AND (deploy_domain IS NULL OR trim(deploy_domain) = '')`,
    [THUNDERSTORE_SOURCE]
  )

  rows.forEach((row) => {
    dbInstance.run(`UPDATE mods SET deploy_domain = ? WHERE id = ?`, [
      resolveModDeployDomain(row),
      row.id
    ])
  })

  const orderedRows = dbInstance.all(
    `SELECT id, game_id, source, endpoint_type, deploy_domain, priority_order, installed_at, created_at
     FROM mods
     WHERE lower(source) <> ?
     ORDER BY game_id ASC,
              lower(source) ASC,
              endpoint_type ASC,
              datetime(NULLIF(installed_at, '')) ASC,
              datetime(created_at) ASC,
              id ASC`,
    [THUNDERSTORE_SOURCE]
  )

  const groupMap = new Map()
  orderedRows.forEach((row) => {
    const groupKey = `${row.game_id}:${String(row.source || '').toLowerCase()}:${row.endpoint_type}`
    if (!groupMap.has(groupKey)) {
      groupMap.set(groupKey, [])
    }
    groupMap.get(groupKey).push(row)
  })

  for (const groupRows of groupMap.values()) {
    if (hasZeroBasedContinuousPriority(groupRows)) {
      continue
    }

    const repairedRows = [...groupRows].sort((left, right) => {
      const priorityDiff = getModPriorityOrder(left) - getModPriorityOrder(right)
      if (priorityDiff !== 0) {
        return priorityDiff
      }

      const installTimeDiff = getModInstallTimestamp(left) - getModInstallTimestamp(right)
      if (installTimeDiff !== 0) {
        return installTimeDiff
      }

      return Number(left.id || 0) - Number(right.id || 0)
    })

    repairedRows.forEach((row, index) => {
      dbInstance.run(`UPDATE mods SET priority_order = ? WHERE id = ?`, [index, row.id])
    })
  }

  dbInstance.run(
    `UPDATE mods
     SET install_model = 'legacy'
     WHERE lower(source) <> ?
       AND (install_model IS NULL OR trim(install_model) = '')`,
    [THUNDERSTORE_SOURCE]
  )

  dbInstance.run(
    `UPDATE mods
     SET compat_flags = '["legacy_unmanaged"]'
     WHERE lower(source) <> ?
       AND (compat_flags IS NULL OR trim(compat_flags) = '' OR trim(compat_flags) = '[]')`,
    [THUNDERSTORE_SOURCE]
  )
}
