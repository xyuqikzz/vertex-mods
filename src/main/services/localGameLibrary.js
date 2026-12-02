import fs from 'node:fs/promises'
import path from 'node:path'
import userPath from '../initPath.js'
import { atomicWrite } from './dlss/files.js'
import createScanWorker from './localGameLibraryWorker.js?nodeWorker'
import { gameLibraryKey } from '../../shared/games/game-library.js'

const CACHE_FILE = path.join(userPath, 'game-library-v1.json')
const SCAN_INTERVAL_MS = 60000
const SCAN_TIMEOUT_MS = 20000
let launcherGames = []
let availability = new Map()
let loadingCache
let pendingScan
let lastScanAt = -Infinity
let attemptedPaths = new Set()
const localProviders = new Map()
export function registerLocalGameProvider(key, readRecords) { localProviders.set(key, readRecords) }

function pathKey(value) {
  const key = path.resolve(value)
  return process.platform === 'win32' ? key.toLowerCase() : key
}

export function gamePathAvailability(value) {
  const target = String(value || '').trim()
  return target ? availability.get(pathKey(target)) ?? null : false
}

export function loadLocalGameLibrary() {
  loadingCache ||= fs.readFile(CACHE_FILE, 'utf8').then((contents) => {
    const cached = JSON.parse(contents)
    if (!Array.isArray(cached.games) || !Array.isArray(cached.paths)) return
    launcherGames = cached.games.filter(game => typeof game?.gameRoot === 'string' && game.gameRoot)
    availability = new Map(cached.paths.filter(entry =>
      Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'boolean'
    ))
  }).catch((error) => {
    if (error.code !== 'ENOENT') console.warn('[Game library] Cache read failed', error.code)
  })
  return loadingCache
}

function runScan(paths, scanLaunchers) {
  return new Promise((resolve, reject) => {
    const worker = createScanWorker({ name: 'vertex-game-library', workerData: { paths, scanLaunchers } })
    const timer = setTimeout(() => {
      reject(new Error('game_library_scan_timeout'))
      worker.terminate().catch(() => {})
    }, SCAN_TIMEOUT_MS)
    timer.unref()
    worker.once('message', result => {
      clearTimeout(timer)
      resolve(result)
    })
    worker.once('error', reject)
    worker.once('exit', () => {
      clearTimeout(timer)
      reject(new Error('game_library_worker_exited'))
    })
    worker.unref()
  })
}

export function refreshLocalGameLibrary(paths = [], { force = false } = {}) {
  const requested = new Map()
  for (const value of paths) {
    const target = String(value || '').trim()
    if (target) requested.set(pathKey(target), path.resolve(target))
  }
  const scanLaunchers = force || Date.now() - lastScanAt >= SCAN_INTERVAL_MS
  if (pendingScan) {
    if ([...requested.keys()].every(key => attemptedPaths.has(key))) return pendingScan
    return pendingScan.then(result => refreshLocalGameLibrary([...requested.values()]) || result)
  }
  if (scanLaunchers) {
    lastScanAt = Date.now()
    attemptedPaths = new Set()
    for (const { gameRoot } of launcherGames) requested.set(pathKey(gameRoot), path.resolve(gameRoot))
  }
  const targets = [...requested].filter(([key]) => !attemptedPaths.has(key))
  if (!scanLaunchers && !targets.length) return null
  for (const [key] of targets) attemptedPaths.add(key)

  pendingScan = runScan(targets.map(([, target]) => target), scanLaunchers).then(async (result) => {
    for (const [target, exists] of result.paths) availability.set(pathKey(target), exists)
    if (scanLaunchers) {
      const discovered = new Map(result.games.map(game => [gameLibraryKey(game), game]))
      // 保留暂时无法访问的安装记录，磁盘恢复后可以继续识别。
      for (const game of launcherGames) {
        const key = gameLibraryKey(game)
        if (!discovered.has(key) && gamePathAvailability(game.gameRoot) !== true) discovered.set(key, game)
      }
      launcherGames = [...discovered.values()]
      const retained = [...requested.values(), ...launcherGames.map(game => game.gameRoot)]
      availability = new Map(retained.map(pathKey).filter(key => availability.has(key))
        .map(key => [key, availability.get(key)]))
    }
    await atomicWrite(CACHE_FILE, JSON.stringify({ games: launcherGames, paths: [...availability] }))
      .catch(error => console.warn('[Game library] Cache write failed', error.code))
    return true
  }).catch(error => {
    console.warn('[Game library] Refresh failed', error.code || error.message)
    return false
  }).finally(() => { pendingScan = null })
  return pendingScan
}

// 首页、游戏库和 DLSS 共用同一份扫描缓存。
export function readLocalGames(managedGames) {
  const games = new Map(launcherGames.map(game => [gameLibraryKey(game), { ...game }]))
  for (const [key, readRecords] of localProviders) {
    for (const record of (key === 'managed-mods' && managedGames) || readRecords()) {
      const game = {
        name: record.name,
        gameRoot: record.gameRoot || record.client_root_path,
        exePath: record.exePath || record.client_exe_path || '',
        sourcePlatform: record.sourcePlatform || record.source || '',
        steamAppId: String(record.steamAppId || record.app_id || '')
      }
      if (!game.gameRoot) continue
      const key = gameLibraryKey(game)
      const existing = games.get(key)
      games.set(key, { ...existing, ...game, name: game.name || existing?.name || '',
        exePath: game.exePath || existing?.exePath || '', steamAppId: game.steamAppId || existing?.steamAppId || '' })
    }
  }
  return [...games.values()]
}

export async function discoverLocalGames({ force = false } = {}) {
  await loadLocalGameLibrary()
  const paths = readLocalGames().flatMap(game => [game.gameRoot, game.exePath])
  await refreshLocalGameLibrary(paths, { force })
  return readLocalGames()
}
