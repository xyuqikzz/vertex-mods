import { createStoredSourceRuleConfig } from '../source/useStoredSourceRuleConfigPage.js'
import { toSafeNumber } from '../../../../../shared/utils/values.js'
import { clientI18n } from '../../../i18n/index.js'
const FICSIT_DEFAULT_APP_ID = 526870

function createDefaultFicsitRuleJson() {
  return {
    schema_version: 5,
    variables: {},
    game: {},
    setup: {
      default_dependencies: []
    },
    default_dependencies: [],
    game_detect: {
      select: {
        strategy: 'highest_confidence'
      },
      candidates: []
    },
    install_rules: []
  }
}

const config = createStoredSourceRuleConfig({
  sourcePlatform: 'ficsit',
  label: 'Ficsit',
  createDefaultRule: createDefaultFicsitRuleJson,
  gameBaseInfo: (id, query) => {
    const appId = toSafeNumber(query?.appId || id, FICSIT_DEFAULT_APP_ID)
    return {
      appId: appId || FICSIT_DEFAULT_APP_ID,
      backendGameId: toSafeNumber(query?.gameId, 0),
      name:
        String(query?.name || '').trim() || clientI18n.i18n.global.t('sourceRules.ficsitGameName'),
      coverImage: String(query?.cover || '').trim()
    }
  },
  gameContext: (_id, _query, game) => ({
    sourcePlatform: 'ficsit',
    gameKey: 'ficsit:' + game.appId,
    gameId: game.backendGameId || null,
    nexusGameId: null,
    appId: game.appId,
    domainName: 'satisfactory',
    gameName: game.name
  })
})
export const useFicsitRuleConfigPage = config.usePage
export const validateFicsitRuleEditorText = config.validateEditorText
