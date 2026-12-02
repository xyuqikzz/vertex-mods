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

export function createGameInstallationIndex() {
  const byKey = new Map()
  const bySteamId = new Map()
  const steamId = (game) => Number(game.steamAppId || game.app_id)

  return {
    add(game) {
      const key = gameLibraryKey(game)
      if (!byKey.has(key)) byKey.set(key, game)
      const id = steamId(game)
      if (!Number.isSafeInteger(id) || id <= 0 || !gameLibraryRoot(game)) return
      if (!bySteamId.has(id)) bySteamId.set(id, new Map())
      const paths = bySteamId.get(id)
      if (!paths.has(key)) paths.set(key, game)
    },
    matches(game) {
      const key = gameLibraryKey(game)
      const exact = byKey.get(key)
      const matches = exact ? [exact] : []
      for (const [otherKey, other] of bySteamId.get(steamId(game)) || []) {
        if (otherKey !== key && isSameGameInstallation(other, game)) matches.push(other)
      }
      return matches
    }
  }
}

// 仅合并展示，每个来源仍保留自己的记录 ID、安装路径和模组数据。
export function groupGameLibrary(records = []) {
  const groups = new Set()
  const groupsByEntry = new Map()
  const index = createGameInstallationIndex()
  let nextOrder = 0
  for (const record of records) {
    const matches = [...new Set(index.matches(record).map(entry => groupsByEntry.get(entry)))]
      .sort((left, right) => left.order - right.order)
    let group = matches[0]
    if (!group) {
      group = { game: record, order: nextOrder++, sourceEntries: [] }
      groups.add(group)
    }
    // 父目录记录可能晚于多个子目录到达，合并所有匹配组以避免依赖记录顺序。
    for (const match of matches.slice(1)) {
      group.sourceEntries.push(...match.sourceEntries)
      for (const entry of match.sourceEntries) groupsByEntry.set(entry, group)
      groups.delete(match)
    }
    group.sourceEntries.push(record)
    groupsByEntry.set(record, group)
    index.add(record)
  }
  return [...groups].map(({ game, sourceEntries }) => ({ ...game,
    libraryKey: gameLibraryKey(game),
    sourceEntries,
    availableSources: [...new Set(sourceEntries.map(record => normalizeSourcePlatform(record.source || record.currentSource)).filter(source => getSourcePlatformDefinition(source)))],
    sourceMeta: Object.assign({}, ...sourceEntries.map(record => Object.fromEntries(Object.entries(record.sourceMeta || {}).filter(([, value]) => value))))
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
