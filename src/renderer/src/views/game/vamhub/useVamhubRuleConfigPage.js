import { createStoredSourceRuleConfig } from '../source/useStoredSourceRuleConfigPage.js'
import { toSafeNumber } from '../../../../../shared/utils/values.js'
import { compileInstallRuleJson } from '../../../../../shared/installation/install-rule-compiler.js'
const VAMHUB_DEFAULT_SOURCE_ID = 'vam'

function resolveSourceId(routeId = '', routeQuery = {}) {
  const rawId = String(
    routeId ||
      routeQuery?.sourceGameId ||
      routeQuery?.sourceSlug ||
      routeQuery?.sourceGameSlug ||
      routeQuery?.sourceGameDomain ||
      ''
  )
    .trim()
    .toLowerCase()
  if (['game:vam', 'vamhub:vam', 'virt-a-mate', 'virtamate'].includes(rawId)) return VAMHUB_DEFAULT_SOURCE_ID
  return rawId || VAMHUB_DEFAULT_SOURCE_ID
}

function createDefaultVamhubRuleJson() {
  const compiled = compileInstallRuleJson({
    schema_version: 5,
    game_detect: {
      select: {
        strategy: 'highest_confidence'
      },
      candidates: [
        {
          id: 'vam_root',
          confidence: 90,
          exe_globs: ['VaM.exe', 'VaM_Updater.exe'],
          root_from: {
            up: 0
          },
          markers: {
            any_dirs: ['AddonPackages']
          }
        }
      ]
    },
    install_rules: [
      {
        id: 'vamhub_var_archive_file',
        name: 'VAM .var 原包安装',
        priority: 900,
        confidence: 95,
        match: {
          min_file_count: 1
        },
        source: {
          type: 'archive_file'
        },
        target: {
          type: 'game_relative',
          path: 'AddonPackages'
        }
      }
    ]
  })
  return compiled || { schema_version: 5, game_detect: { candidates: [] }, install_rules: [] }
}

const config = createStoredSourceRuleConfig({
  sourcePlatform: 'vamhub',
  label: 'VAM-Hub',
  createDefaultRule: createDefaultVamhubRuleJson,
  gameBaseInfo: (_id, query) => ({
    appId: toSafeNumber(query.appId, 0),
    backendGameId: toSafeNumber(query.gameId || query.backendGameId, 0),
    name: String(query.name || '').trim() || 'Virt a Mate',
    coverImage: String(query.cover || '').trim()
  }),
  gameContext: (id, query, game) => {
    const sourceId = resolveSourceId(id, query)
    return {
      sourcePlatform: 'vamhub',
      gameKey: 'vamhub:' + sourceId,
      gameId: game.backendGameId || null,
      nexusGameId: null,
      appId: game.appId || null,
      domainName: sourceId,
      gameName: game.name
    }
  }
})
export const useVamhubRuleConfigPage = config.usePage
export const validateVamhubRuleEditorText = config.validateEditorText
export function loadPrivateVamhubRule(sourceId) {
  return config.loadPrivateRule({ gameKey: 'vamhub:' + sourceId })
}
