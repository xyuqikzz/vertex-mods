import { hasInstalledFileEvidence } from '../../../../services/deployment/installedFileEvidence.js'
import { all, buildUpdateSql, run } from './db.js'
import {
  ITEM_STATE,
  nowIso,
  stringifyJson,
  toSafeNumber,
  toSafeText
} from '../contracts.js'
import { parseItemDependencyRefs, parseItemMetadata } from '../itemMetadata.js'
import { sanitizeSourceInstallTaskPayloadForPersistence } from '../taskSecurity.js'

// 纯元数据解析已下沉 itemMetadata.js（无 DB 依赖），此处再导出以保持 taskStore 公共 API 不变。
export { parseItemDependencyRefs, parseItemMetadata }

export function insertItem(item = {}) {
  const now = nowIso()
  run(
    `
      INSERT INTO source_install_job_item
        (job_id, item_id, item_type, source_mod_key, dependency_key, install_key, artifact_key,
         title, version, state, progress, error_message, failure_stage, failure_json,
         health_status, health_json, conflict_json, install_plan_json, transaction_id,
         transaction_status, rollback_status, rollback_error, change_set_json, metadata_json,
         created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    [
      toSafeText(item.job_id || item.jobId),
      toSafeText(item.item_id || item.itemId),
      toSafeText(item.item_type || item.itemType, 'main'),
      toSafeText(item.source_mod_key || item.sourceModKey),
      toSafeText(item.dependency_key || item.dependencyKey),
      toSafeText(item.install_key || item.installKey),
      toSafeText(item.artifact_key || item.artifactKey),
      toSafeText(item.title, '安装项'),
      toSafeText(item.version),
      toSafeText(item.state, ITEM_STATE.CREATED),
      toSafeNumber(item.progress, 0),
      toSafeText(item.error_message || item.errorMessage),
      toSafeText(item.failure_stage || item.failureStage),
      stringifyJson(item.failure_json ?? item.failure ?? {}, '{}'),
      toSafeText(item.health_status || item.healthStatus),
      stringifyJson(item.health_json ?? item.health ?? {}, '{}'),
      stringifyJson(item.conflict_json ?? item.conflict ?? {}, '{}'),
      stringifyJson(item.install_plan_json ?? item.installPlan ?? {}, '{}'),
      toSafeText(item.transaction_id || item.transactionId),
      toSafeText(item.transaction_status || item.transactionStatus || 'none'),
      toSafeText(item.rollback_status || item.rollbackStatus || 'none'),
      toSafeText(item.rollback_error || item.rollbackError),
      stringifyJson(item.change_set_json ?? item.changeSet ?? {}, '{}'),
      stringifyJson(
        sanitizeSourceInstallTaskPayloadForPersistence(item.metadata_json ?? item.metadata ?? {}),
        '{}'
      ),
      toSafeText(item.created_at, now),
      toSafeText(item.updated_at, now)
    ]
  )
}

export function updateItem(itemId = '', patch = {}) {
  const safeItemId = toSafeText(itemId)
  if (!safeItemId) return
  const { sql, params } = buildUpdateSql('source_install_job_item', 'item_id', safeItemId, patch)
  run(sql, params)
}

export function getJobItems(jobId = '') {
  return all(`SELECT * FROM source_install_job_item WHERE job_id = ? ORDER BY id ASC`, [
    toSafeText(jobId)
  ])
}

export function getItemsByArtifactKey(artifactKey = '') {
  return all(`SELECT * FROM source_install_job_item WHERE artifact_key = ? ORDER BY id ASC`, [
    toSafeText(artifactKey)
  ])
}

function normalizeVersionText(value = '') {
  return toSafeText(value).toLowerCase()
}

function buildSourceModKeyCandidates(source = '', sourceModKey = '', installPayload = {}) {
  const candidates = new Set()
  const safeKey = toSafeText(sourceModKey)
  if (safeKey) {
    candidates.add(safeKey)
  }

  const modId = toSafeText(installPayload.modId || installPayload.sourceModId)
  const fileId = toSafeText(installPayload.id || installPayload.fileId || installPayload.sourceFileId)
  if ((source === 'nexus' || source === 'modio') && modId && fileId) {
    candidates.add(`${source}:${modId}:${fileId}`)
    candidates.add(`${modId}:${fileId}`)
  }
  if (source === 'ficsit') {
    const modReference = toSafeText(
      installPayload.modReference || installPayload.sourceModKey || installPayload.source_mod_key
    )
    if (modReference) {
      candidates.add(`ficsit:${modReference}`)
      candidates.add(modReference)
    }
  }
  if (source === 'thunderstore') {
    const community = toSafeText(installPayload.community)
    const fullName = toSafeText(
      installPayload.packageFullName || installPayload.fullName || installPayload.sourceModId
    )
    const version = toSafeText(installPayload.version)
    if (community && fullName) {
      candidates.add(`thunderstore:${community}:${fullName}`)
      if (version) {
        candidates.add(`thunderstore:${community}:${fullName}:${version}`)
      }
    }
    if (fullName) {
      candidates.add(fullName)
    }
  }

  if (safeKey.startsWith('nexus:') || safeKey.startsWith('modio:')) {
    const keyParts = safeKey.split(':')
    if (keyParts.length >= 3) {
      candidates.add(`${keyParts[1]}:${keyParts[2]}`)
    }
  }
  if (safeKey.startsWith('ficsit:')) {
    candidates.add(safeKey.slice('ficsit:'.length))
  }
  if (safeKey.startsWith('thunderstore:')) {
    const keyParts = safeKey.split(':')
    if (keyParts.length >= 3) {
      candidates.add(keyParts[2])
      candidates.add(keyParts.slice(0, 3).join(':'))
      if (keyParts.length >= 4) {
        candidates.add(keyParts.slice(0, 4).join(':'))
      }
    }
  }

  return [...candidates].filter(Boolean)
}

function resolveItemGame(source, payload) {
  const localId = Number(payload.localGameInstallationId || 0)
  const local = localId > 0 ? all('SELECT * FROM games WHERE id=?', [localId])[0] : null
  if (localId && !local) return null
  const meta = payload.sourceMeta || {}
  const sourceId = toSafeText(payload.sourceGameId || payload.community || meta.sourceId)
  const slug = toSafeText(payload.sourceGameSlug || payload.domainName || meta.sourceSlug)
  const appId = toSafeText(payload.appId || payload.appid || payload.steamAppId)
  if (!sourceId && !slug && !appId) return local
  // gameId is also used for platform IDs. Only a unique registered installation is authoritative.
  const rows = all(`SELECT * FROM games WHERE lower(source)=? AND
    ((?<>'' AND source_id=?) OR (?<>'' AND source_slug=? COLLATE NOCASE) OR (?<>'' AND app_id=?))
    LIMIT 2`, [source, sourceId, sourceId, slug, slug, appId, appId])
  if (rows.length > 1 || (local && rows.length && rows[0].id !== local.id)) return null
  return rows[0] || local
}

export function findInstalledModByItem(item = {}) {
  const metadata = item.metadata || parseItemMetadata(item)
  const payload = metadata.installPayload || {}
  const source = toSafeText(payload.sourceType || payload.source || metadata.source).toLowerCase()
  const version = normalizeVersionText(item.version || payload.version || payload.modVersion)
  const endpoint = Number(payload.taskType ?? payload.endpointType ?? 0)
  const profile = toSafeText(payload.profileName || payload.targetProfileName || payload.sourceMeta?.profileName || 'default').toLowerCase()
  if (!source || !version || ![0, 1].includes(endpoint) ||
      (payload.endpointType != null && Number(payload.endpointType) !== endpoint)) return null
  const game = resolveItemGame(source, payload)
  if (!game || (source !== 'thunderstore' && endpoint === 0 && Number(game.is_server_installed) === 1 &&
      Number(game.server_install_mod_type) === 1 && Number(payload.installType) !== 1)) return null
  if (payload.sourceModpackInstanceId && payload.sourceModpackOperation === 'replace' &&
      ![ITEM_STATE.INSTALLED, ITEM_STATE.SKIPPED_INSTALLED].includes(item.state)) return null
  const base = `SELECT * FROM mods WHERE game_id=? AND endpoint_type=? AND lower(source)=?
    AND lower(COALESCE(NULLIF(profile_name,''),'default'))=?`
  const params = [game.id, endpoint, source, profile]
  let rows
  if (payload.updateTargetModId) {
    rows = all(base + ' AND id=? AND mod_id=? AND option_id=?', [...params, payload.updateTargetModId, payload.modId, payload.id])
    if (String(payload.id) === String(payload.updateExpectedFileId) &&
        version === normalizeVersionText(payload.updateExpectedVersion)) return null
  } else {
    const keys = buildSourceModKeyCandidates(source, item.source_mod_key || payload.sourceModKey, payload)
    if (!keys.length) return null
    rows = all(base + ` AND is_active=? AND source_mod_key IN (${keys.map(() => '?').join(',')})`,
      [...params, payload.deferActivation === true ? 0 : 1, ...keys])
  }
  const matches = rows.filter((r) => normalizeVersionText(r.version || r.mod_version) === version)
  if (matches.length !== 1 || !hasInstalledFileEvidence(matches[0], !!payload.sourceModpackInstanceId)) return null
  return matches[0]
}
