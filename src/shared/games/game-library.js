import { getSourcePlatformDefinition, normalizeSourcePlatform } from '../sources/source-platform-registry.js'

function gameLibraryRoot(game = {}) {
  return String(game.client_root_path || game.gameRoot || game.dir || '').trim().replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
}

export function gameLibraryKey(game = {}) {
  const root = gameLibraryRoot(game)
  if (root) return `path:${root}`
  const appId = String(game.steamAppId || game.app_id || '').trim()
  if (appId && appId !== '0') return `steam:${appId}`
  return `source:${normalizeSourcePlatform(game.source)}:${game.source_id || game.id || ''}`
}

export function isSameGameInstallation(left = {}, right = {}) {
  if (gameLibraryKey(left) === gameLibraryKey(right)) return true

  const leftAppId = Number(left.steamAppId || left.app_id)
  const rightAppId = Number(right.steamAppId || right.app_id)
  if (!Number.isSafeInteger(leftAppId) || leftAppId <= 0 || leftAppId !== rightAppId) return false

  const leftRoot = gameLibraryRoot(left)
  const rightRoot = gameLibraryRoot(right)
  // 模组来源可能记录可执行文件的子目录；相同 Steam 游戏且目录存在包含关系时才合并。
  // 不按名称或仅按 AppId 合并，避免吞掉同名游戏和其他目录中的独立安装。
  return Boolean(leftRoot && rightRoot) && (
    leftRoot.startsWith(`${rightRoot}/`) || rightRoot.startsWith(`${leftRoot}/`)
  )
}

// 仅合并展示，每个来源仍保留自己的记录 ID、安装路径和模组数据。
export function groupGameLibrary(records = []) {
  const groups = new Map()
  for (const record of records) {
    const matches = [...groups.values()].filter(group =>
      group.sourceEntries.some(entry => isSameGameInstallation(entry, record))
    )
    let group = matches[0]
    if (!group) {
      const key = gameLibraryKey(record)
      group = { ...record, libraryKey: key, sourceEntries: [] }
      groups.set(key, group)
    }
    // 父目录记录可能晚于多个子目录到达，合并所有匹配组以避免依赖记录顺序。
    for (const match of matches.slice(1)) {
      group.sourceEntries.push(...match.sourceEntries)
      groups.delete(match.libraryKey)
    }
    group.sourceEntries.push(record)
  }
  return [...groups.values()].map(game => ({ ...game,
    availableSources: [...new Set(game.sourceEntries.map(record => normalizeSourcePlatform(record.source || record.currentSource)).filter(source => getSourcePlatformDefinition(source)))],
    sourceMeta: Object.assign({}, ...game.sourceEntries.map(record => Object.fromEntries(Object.entries(record.sourceMeta || {}).filter(([, value]) => value))))
  }))
}

export function sourceLibraryMeta(game = {}) {
  return {
    sourceId: String(game.source_id || game.sourceId || ''),
    sourceSlug: String(game.source_slug || game.sourceSlug || ''),
    modioGameId: String(game.source_id || game.modioGameId || ''),
    gameId: String(game.game_id || game.gameId || ''),
    backendGameId: String(game.game_id || ''),
    nameId: String(game.source_slug || ''),
    gameName: String(game.name || game.chineseTitle || ''),
    coverImage: String(game.cover_image || game.coverImage || '')
  }
}

export function sourceLibraryRoute(game, source, action = '') {
  const meta = game.sourceMeta?.[source] || sourceLibraryMeta(game)
  const id = meta.sourceId || meta.modioGameId || game.source_id
  if (!id) return null
  const query = {
    name: game.name || game.chineseTitle || '', gameName: game.name || game.chineseTitle || '',
    englishTitle: game.english_name || game.englishTitle || '', cover: game.cover_image || game.coverImage || '',
    sourceSlug: meta.sourceSlug || '', gameKey: game.gameKey || meta.sourceSlug || '',
    nameId: meta.nameId || '', appId: String(game.app_id || game.steamAppId || ''),
    gameId: String(meta.backendGameId || ''), ...(action ? { action } : {})
  }
  if (['gamebanana', 'steam-workshop'].includes(source)) return { path: `/app/game/community/${source}/${encodeURIComponent(id)}`, query }
  if (['modio', 'vamhub'].includes(source)) return { path: `/app/game/${source}/mod/list/${encodeURIComponent(id)}`, query }
  return null
}
