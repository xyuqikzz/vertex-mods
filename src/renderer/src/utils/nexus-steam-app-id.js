// 游戏库和首页快捷启动共用：Nexus 游戏记录没有 Steam AppId 时，按后台游戏 ID 查游戏详情补上。
// 每个页面各建一个解析器，缓存跟随页面实例。
import { GET_GAME_DETAILS } from '@renderer/api/modules/game.js'
import { toSafeNumber } from '../../../shared/utils/values.js'
import { normalizeSourcePlatform } from '../../../shared/sources/source-platform-registry.js'

export function getGameSteamAppId(game = {}) {
  return toSafeNumber(game?.steamAppId || game?.app_id || game?.appId || game?.steam_app_id, 0)
}

export function createNexusSteamAppIdResolver(logLabel = '[Nexus]') {
  let appIdByBackendGameId = {}

  return async function ensureNexusSteamAppId(game = {}) {
    const existingAppId = getGameSteamAppId(game)
    if (existingAppId > 0) {
      return existingAppId
    }

    const sourceType = normalizeSourcePlatform(
      game?.source || game?.currentSource || game?.sourceType
    )
    const backendGameId = toSafeNumber(game?.game_id || game?.sourceMeta?.nexus?.backendGameId, 0)
    if (sourceType !== 'nexus' || backendGameId <= 0) {
      return 0
    }

    const cachedAppId = toSafeNumber(appIdByBackendGameId[backendGameId], 0)
    if (cachedAppId > 0) {
      game.steamAppId = cachedAppId
      game.app_id = String(cachedAppId)
      return cachedAppId
    }

    try {
      const detail = (await GET_GAME_DETAILS(backendGameId)) || {}
      const resolvedAppId = toSafeNumber(
        detail?.steamAppId || detail?.app_id || detail?.appId || detail?.steam_app_id,
        0
      )
      if (resolvedAppId > 0) {
        appIdByBackendGameId = { ...appIdByBackendGameId, [backendGameId]: resolvedAppId }
        game.steamAppId = resolvedAppId
        game.app_id = String(resolvedAppId)
        return resolvedAppId
      }
    } catch (error) {
      console.warn(`${logLabel} 读取 Nexus 游戏 AppId 失败`, error)
    }

    return 0
  }
}
