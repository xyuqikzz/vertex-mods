import fs from 'fs'
import path from 'path'
import { PRECHECK_STATUS, TERMINAL_ITEM_STATES, parseJsonObject, resolveArtifactDownloadUrl, toSafeText } from './contracts.js'
import { resolveNexusAuthorizationTarget } from './nexusAuthorizationTask.js'
import { normalizeWorkshopTarget } from '../../../../shared/sources/steam-workshop.js'

function createCheck(
  key = '',
  status = PRECHECK_STATUS.PASSED,
  title = '',
  message = '',
  detail = {}
) {
  return {
    key,
    status,
    title,
    message,
    detail
  }
}

function resolveMetadata(item = {}) {
  if (item.metadata && typeof item.metadata === 'object') {
    return item.metadata
  }
  return parseJsonObject(item.metadata_json, {})
}

function getPathSegments(value = '') {
  return toSafeText(value).replace(/\\/g, '/').split('/').filter(Boolean)
}

function collectPathSafetyChecks(item = {}) {
  const metadata = resolveMetadata(item)
  const installPayload =
    metadata.installPayload && typeof metadata.installPayload === 'object'
      ? metadata.installPayload
      : {}
  const checks = []
  const pathFields = [
    ['targetRelativePath', installPayload.targetRelativePath],
    ['target_relative_path', installPayload.target_relative_path],
    ['relativePath', installPayload.relativePath],
    ['relative_path', installPayload.relative_path]
  ]

  for (const [field, value] of pathFields) {
    const text = toSafeText(value)
    if (!text) {
      continue
    }
    const segments = getPathSegments(text)
    if (path.isAbsolute(text) || /^[A-Za-z]:/.test(text) || segments.includes('..')) {
      checks.push(
        createCheck(
          `path_safe:${item.item_id}:${field}`,
          PRECHECK_STATUS.BLOCKED,
          '路径安全',
          '安装规则包含不安全的相对路径',
          { field, value: text }
        )
      )
    }
  }

  return checks
}

export function runInstallPrecheck(options = {}) {
  const job = options.job || {}
  const items = Array.isArray(options.items) ? options.items : []
  const artifacts = Array.isArray(options.artifacts) ? options.artifacts : []
  const artifactMap = new Map(artifacts.map((item) => [toSafeText(item.artifact_key), item]))
  const workshopComponent = options.workshopComponent
  const checks = []

  if (items.length > 0) {
    checks.push(
      createCheck('items', PRECHECK_STATUS.PASSED, '安装项', `共 ${items.length} 个安装项`)
    )
  } else {
    checks.push(createCheck('items', PRECHECK_STATUS.BLOCKED, '安装项', '任务没有可安装项'))
  }

  const gameRoot = toSafeText(job.game_root || job.gameRoot)
  const hasInstallItems = items.some((item) => resolveMetadata(item).purpose !== 'download_only')
  if (hasInstallItems && !gameRoot) {
    // 部分来源不需要游戏目录，由安装规则自行解析；用户无事可做，不算警告。
    checks.push(
      createCheck(
        'game_root',
        PRECHECK_STATUS.PASSED,
        '游戏目录',
        '任务未提供游戏目录，由安装规则解析'
      )
    )
  } else if (hasInstallItems && fs.existsSync(gameRoot)) {
    checks.push(
      createCheck('game_root', PRECHECK_STATUS.PASSED, '游戏目录', '游戏目录存在', {
        path: gameRoot
      })
    )
  } else if (hasInstallItems) {
    checks.push(
      createCheck('game_root', PRECHECK_STATUS.BLOCKED, '游戏目录', '游戏目录不存在', {
        path: gameRoot
      })
    )
  }

  for (const item of items) {
    const artifactKey = toSafeText(item.artifact_key)
    const artifact = artifactMap.get(artifactKey)
    const title = toSafeText(item.title, '安装项')
    const metadata = resolveMetadata(item)
    const filePath = toSafeText(artifact?.file_path)
    const fileExists = Boolean(filePath && fs.existsSync(filePath))
    const thunderstore = artifact?.source === 'thunderstore'
    const downloadUrl = thunderstore ? resolveArtifactDownloadUrl(metadata.entry, artifact) : toSafeText(artifact?.download_url)
    const workshopTarget = metadata.source === 'steam-workshop' ? metadata.entry?.item?.workshopDownload : null
    // 恢复任务时不为已结束的工坊项重新要求下载插件。
    if (workshopTarget && TERMINAL_ITEM_STATES.has(item.state)) continue
    const installPayload =
      metadata.installPayload && typeof metadata.installPayload === 'object'
        ? metadata.installPayload
        : {}

    if (!artifact) {
      checks.push(
        createCheck(
          `artifact:${item.item_id}`,
          PRECHECK_STATUS.BLOCKED,
          '下载产物',
          `缺少下载产物记录：${title}`,
          { itemId: item.item_id, artifactKey }
        )
      )
    } else if (workshopTarget && !fileExists) {
      try {
        normalizeWorkshopTarget(workshopTarget)
        if (workshopComponent) {
          checks.push(createCheck(`workshop_component:${item.item_id}`, PRECHECK_STATUS.BLOCKED,
            workshopComponent.title, workshopComponent.message, { code: workshopComponent.code }))
        } else {
          checks.push(createCheck(`workshop:${item.item_id}`, PRECHECK_STATUS.PASSED, 'Steam下载', 'Steam 下载目标已准备'))
        }
      } catch {
        checks.push(createCheck(`workshop:${item.item_id}`, PRECHECK_STATUS.BLOCKED, 'Steam下载', 'Steam 下载目标无效'))
      }
    } else if (filePath && (fileExists || downloadUrl || !thunderstore)) {
      // 文件不在了会自动重新下载，不算警告。
      checks.push(
        createCheck(
          `artifact_file:${item.item_id}`,
          PRECHECK_STATUS.PASSED,
          '下载文件',
          fileExists ? `下载文件可复用：${title}` : `下载文件已不在，将重新下载：${title}`,
          { path: artifact.file_path, artifactKey, exists: fileExists }
        )
      )
    } else if (downloadUrl) {
      checks.push(
        createCheck(
          `artifact_source:${item.item_id}`,
          PRECHECK_STATUS.PASSED,
          '下载地址',
          `下载产物具备来源：${title}`,
          { artifactKey }
        )
      )
    } else if (resolveNexusAuthorizationTarget({ ...item, metadata })) {
      checks.push(
        createCheck(
          `artifact_authorization:${item.item_id}`,
          PRECHECK_STATUS.PASSED,
          'Nexus 下载授权',
          `下载目标已记录，可从任务中心完成授权：${title}`,
          { artifactKey }
        )
      )
    } else {
      checks.push(
        createCheck(
          `artifact_source:${item.item_id}`,
          PRECHECK_STATUS.BLOCKED,
          '下载地址',
          `缺少下载地址或本地文件：${title}`,
          { artifactKey }
        )
      )
    }

    if (metadata.purpose === 'download_only') continue

    if (Object.keys(installPayload).length > 0) {
      checks.push(
        createCheck(
          `install_payload:${item.item_id}`,
          PRECHECK_STATUS.PASSED,
          '安装上下文',
          `安装上下文已准备：${title}`
        )
      )
    } else {
      checks.push(
        createCheck(
          `install_payload:${item.item_id}`,
          PRECHECK_STATUS.WARNING,
          '安装上下文',
          `安装上下文为空：${title}`
        )
      )
    }

    // 冲突、依赖、回滚策略要等下载后生成预案才知道，由安装引擎在预案阶段判断；
    // 这里不再读上一次留下的预案，避免用旧结果拦下重试。
    checks.push(...collectPathSafetyChecks(item))
  }

  const warnings = checks.filter((item) => item.status === PRECHECK_STATUS.WARNING)
  const blockers = checks.filter((item) => item.status === PRECHECK_STATUS.BLOCKED)
  const status = blockers.length
    ? PRECHECK_STATUS.BLOCKED
    : warnings.length
      ? PRECHECK_STATUS.WARNING
      : PRECHECK_STATUS.PASSED

  return {
    status,
    summary:
      status === PRECHECK_STATUS.BLOCKED
        ? '预检发现阻断问题'
        : status === PRECHECK_STATUS.WARNING
          ? '预检通过但存在警告'
          : hasInstallItems ? '可以自动安装' : '可以开始下载',
    checks,
    warnings,
    blockers
  }
}
