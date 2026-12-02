import { getAllGames, getAllMods } from '../../db/games/game.js'
import { readGameListSnapshot } from '../../services/gameCatalog.js'
import { loadLocalGameLibrary, refreshLocalGameLibrary } from '../../services/localGameLibrary.js'
import { shouldDeferLocalModRefresh } from './localModRefresh.js'

const repliesByScan = new WeakMap()

export async function replyGameListSnapshot(event, channel = 'getGameListDataSuccess', options = {}) {
  try {
    await loadLocalGameLibrary()
    if (event.sender?.isDestroyed?.()) return
    const snapshot = readGameListSnapshot()
    const force = options.force === true
    const refresh = options.refresh !== false && refreshLocalGameLibrary(snapshot.flatMap(game => [
      game.client_root_path, game.client_exe_path, game.is_server_installed && game.server_exe_path
    ]), { force })
    event.reply(channel, snapshot, { refreshing: Boolean(refresh) })
    if (!refresh) return

    let replies = repliesByScan.get(refresh)
    if (!replies) {
      replies = new Map()
      repliesByScan.set(refresh, replies)
      void refresh.then(success => {
        const snapshot = readGameListSnapshot()
        for (const channels of replies.values()) {
          for (const [replyChannel, reply] of channels) {
            if (!reply.event.sender?.isDestroyed?.()) {
              reply.event.reply(replyChannel, snapshot, { manual: reply.manual, scanFailed: !success })
            }
          }
        }
      }).catch(error => console.warn('[Game library] Snapshot reply failed', error.code))
    }
    const sender = event.sender?.id ?? event.sender ?? event
    if (!replies.has(sender)) replies.set(sender, new Map())
    const channels = replies.get(sender)
    channels.set(channel, { event, manual: force || channels.get(channel)?.manual === true })
  } catch (error) {
    console.warn('[Game library] Snapshot read failed', error.code)
    if (!event.sender?.isDestroyed?.()) event.reply(channel, [], { manual: options.force === true, scanFailed: true })
  }
}

export function getLocalGameData(event) {
  const allGames = getAllGames()
  event.reply('modifyLocalData', {
    type: 'localGameList',
    params: allGames
  })
  void replyGameListSnapshot(event)
}

export function getLocalModData(event) {
  if (shouldDeferLocalModRefresh()) return
  const allMods = getAllMods()
  event.reply('modifyLocalData', {
    type: 'localModList',
    params: allMods
  })
  void replyGameListSnapshot(event, 'getGameListDataSuccess', { refresh: false })
}
