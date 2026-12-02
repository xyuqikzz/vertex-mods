import fs from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { discover } from './dlss/swapper/library.js'

const games = workerData.scanLaunchers
  ? discover().games.map(({ name, dir, launcher, id }) => ({
      name,
      gameRoot: dir,
      sourcePlatform: launcher,
      steamAppId: launcher === 'Steam' ? String(id || '') : ''
    }))
  : []

const paths = new Map(games.map(({ gameRoot }) => [gameRoot, true]))
for (const target of workerData.paths) {
  try {
    fs.accessSync(target, fs.constants.F_OK)
    paths.set(target, true)
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) paths.set(target, false)
  }
}

parentPort.postMessage({ games, paths: [...paths] })
