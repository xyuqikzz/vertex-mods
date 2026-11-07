// 任务中心的游戏图标：用「我的游戏」里同一份游戏库快照的封面图，按游戏目录或来源 ID 对应到任务。
// 没有封面或图片加载失败时显示游戏名第一个字；未知游戏显示图标。规格见 Vertex 项目文档《任务中心列表精细化》第 1 节。
import { computed, reactive, ref } from 'vue'
import { normalizeSourcePlatform } from '../../../../../../shared/sources/source-platform-registry.js'

const libraryGames = ref([])
const failedCovers = reactive(new Set())

function text(value = '') {
  return String(value ?? '').trim()
}

function normalizeRoot(value = '') {
  return text(value).replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
}

function libraryCover(game = {}) {
  return text(game.cover_image || game.coverImage || game.background_image)
}

function libraryRoot(game = {}) {
  return normalizeRoot(game.client_root_path || game.gameRoot || game.dir)
}

const coverIndex = computed(() => {
  const roots = []
  const ids = new Map()
  for (const game of libraryGames.value) {
    const cover = libraryCover(game)
    if (!cover) continue
    const root = libraryRoot(game)
    if (root) roots.push({ root, cover })
    const source = normalizeSourcePlatform(game.source || game.currentSource || '')
    for (const id of [game.source_id, game.source_slug, game.sourceId, game.sourceSlug]) {
      const key = text(id).toLowerCase()
      if (source && key && !ids.has(`${source}:${key}`)) ids.set(`${source}:${key}`, cover)
    }
    const appId = text(game.app_id || game.steamAppId)
    if (appId && appId !== '0' && !ids.has(`steam:${appId}`)) ids.set(`steam:${appId}`, cover)
  }
  return { roots, ids }
})

/** 任务中心挂载和手动刷新时调用，data 为主进程 getGameListData 的快照。 */
export function setTaskCenterLibraryGames(data = []) {
  libraryGames.value = Array.isArray(data) ? data : []
}

export function markTaskCenterCoverFailed(url = '') {
  if (url) failedCovers.add(url)
}

function findCover({ gameRoot = '', gameKey = '' } = {}) {
  const { roots, ids } = coverIndex.value
  const root = normalizeRoot(gameRoot)
  if (root) {
    const exact = roots.find((entry) => entry.root === root)
    if (exact) return exact.cover
    // 模组来源可能记录游戏目录的子目录（如可执行文件所在目录），按包含关系对应。
    const nested = roots.find(
      (entry) => root.startsWith(`${entry.root}/`) || entry.root.startsWith(`${root}/`)
    )
    if (nested) return nested.cover
  }
  const key = text(gameKey)
  const separator = key.indexOf(':')
  if (separator > 0) {
    const source = normalizeSourcePlatform(key.slice(0, separator))
    const id = key.slice(separator + 1).toLowerCase()
    return ids.get(`${source}:${id}`) || ids.get(`steam:${id}`) || ''
  }
  return ''
}

/** 游戏名第一个字：跳过开头的空格和标点，英文字母转大写；没有游戏名返回空。 */
export function gameInitial(name = '') {
  const match = text(name).match(/[\p{L}\p{N}]/u)
  return match ? match[0].toLocaleUpperCase() : ''
}

/** { cover, initial }：cover 为空时显示 initial；两者都为空时显示未知游戏图标。 */
export function resolveTaskCenterGameArt({ gameRoot = '', gameKey = '', gameName = '' } = {}) {
  const cover = findCover({ gameRoot, gameKey })
  return {
    cover: cover && !failedCovers.has(cover) ? cover : '',
    initial: gameInitial(gameName)
  }
}
