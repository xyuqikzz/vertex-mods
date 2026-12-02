import { generateThirdPartyNotices } from './generate-third-party-notices.mjs'
import { createRequire } from 'node:module'
import { parseDependencyTreeOutput } from './lib/dependency-tree-json.mjs'

const require = createRequire(import.meta.url)
const windowsSqliteFilter = '!node_modules/better-sqlite3/prebuilds/!(win32-${arch}).node'

export default async function preparePackage(context) {
  // 单独的 Windows 排除清单会触发 builder 的默认全量匹配。把规则加到现有的应用文件清单。
  const appFiles = context.packager.config.files?.find(set => set.filter?.includes('out/main/**'))?.filter
  if (!appFiles) throw new Error('未找到客户端打包文件清单')
  const sqliteFilterIndex = appFiles.indexOf(windowsSqliteFilter)
  if (context.electronPlatformName === 'win32') {
    if (sqliteFilterIndex === -1) appFiles.push(windowsSqliteFilter)
  } else if (sqliteFilterIndex !== -1) {
    appFiles.splice(sqliteFilterIndex, 1)
  }

  if (process.platform === 'win32') {
    const { version } = require('app-builder-lib/package.json')
    if (version !== '26.18.1')
      throw new Error('更新 electron-builder 后需复核 Windows 依赖 JSON 兼容处理')
    const {
      NodeModulesCollector
    } = require('app-builder-lib/out/node-module-collector/nodeModulesCollector.js')
    NodeModulesCollector.prototype.parseDependenciesTree = parseDependencyTreeOutput
  }
  const result = await generateThirdPartyNotices({ root: context.packager.projectDir })
  console.log(`[licenses] included original notices for ${result.count} npm packages`)
  if (result.missing.length)
    console.warn(`[licenses] packages without bundled license text: ${result.missing.join(', ')}`)
}
