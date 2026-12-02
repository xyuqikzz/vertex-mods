import { useCompiledSourceRuleActions } from '../source/useCompiledSourceRuleActions.js'
import { toSafeNumber } from '../../../../../shared/utils/values.js'
import { clientI18n } from '../../../i18n/index.js'
const uiText = (key, params) => clientI18n.i18n.global.t(key, params)
import { computed, ref } from 'vue'
import ipcRenderer, { invokeInstallWrite } from '@renderer/common/ipcRenderer.js'
import {
  GET_SHARED_INSTALL_RULE,
} from '@renderer/api/modules/game.js'
import {
  compileInstallRuleJson,
  parseInstallRuleJsonText
} from '../../../../../shared/installation/install-rule-compiler.js'
import { createDefaultInstallConfigRuleJson } from '@views/game/nexus/nexus-config-profile-utils.js'
import {
  buildRuleEditorText,
  createProfileSnapshotStorage,
  normalizeRouteIdentifier,
  stringifyRuleJson,
  toSerializableJsonValue,
  validateRuleEditorText
} from '../source/install-config-rule-utils.js'

const MODIO_SOURCE_PLATFORM = 'modio'
// 旧版本把当前方案存在 modio-active-install-config-profile 前缀下，读取时回退。
const profileSnapshotStorage = createProfileSnapshotStorage({
  sourcePlatform: MODIO_SOURCE_PLATFORM,
  legacyPrefix: 'modio-active-install-config-profile',
  resolveGameKey: (source, sourcePlatform) =>
    String(source?.gameKey || '').trim() ||
    (source?.appId ? `${sourcePlatform}:${source.appId}` : '') ||
    (source?.domainName ? `${sourcePlatform}:${source.domainName}` : '')
})

function buildRuleSignature(ruleJson = '') {
  return stringifyRuleJson(ruleJson)
}

function parseModioRuleJson(rawRuleJson) {
  if (rawRuleJson && typeof rawRuleJson === 'object' && !Array.isArray(rawRuleJson)) {
    return compileInstallRuleJson(rawRuleJson)
  }

  const text = String(rawRuleJson || '').trim()
  if (!text) {
    return {}
  }

  return compileInstallRuleJson(parseInstallRuleJsonText(text))
}

function hasModioInstallRuleContent(rule = null) {
  const ruleJson =
    rule?.ruleJson && typeof rule.ruleJson === 'object' && !Array.isArray(rule.ruleJson)
      ? rule.ruleJson
      : null
  const installRules = Array.isArray(ruleJson?.install_rules)
    ? ruleJson.install_rules
    : Array.isArray(ruleJson?.installRules)
      ? ruleJson.installRules
      : []

  return installRules.length > 0
}

function isLocalRuleSourceType(sourceType = '') {
  const safeSourceType = String(sourceType || '').trim()
  return !!safeSourceType && safeSourceType !== 'server'
}

function normalizeModioGameRulePayload(rawPayload = {}, gameBaseInfo = {}) {
  const source = rawPayload && typeof rawPayload === 'object' ? rawPayload : {}
  const nestedRule =
    source.rule && typeof source.rule === 'object' && !Array.isArray(source.rule)
      ? source.rule
      : null
  const target = nestedRule || source
  const rawRuleJson =
    target.ruleJson ??
    target.rule_json ??
    target.ruleJsonText ??
    target.rule_json_text ??
    target.ruleBody ??
    target.rule_body ??
    source.ruleJsonText ??
    source.rule_json_text ??
    (target.install_rules || target.installRules || target.game_detect || target.gameDetect
      ? target
      : {})
  let ruleJson = {}

  try {
    ruleJson = parseModioRuleJson(rawRuleJson)
  } catch (error) {
    console.warn('[MODIO] 安装规则解析失败', error)
    ruleJson = {}
  }

  return {
      ...target,
    id: toSafeNumber(target.id || source.id, 0),
    modioGameId: toSafeNumber(
      target.modioGameId || target.modio_game_id || source.modioGameId || gameBaseInfo.modioGameId,
      0
    ),
    gameId: toSafeNumber(
      target.gameId || target.game_id || source.gameId || source.game_id || gameBaseInfo.backendGameId,
      0
    ),
    nameId: String(
      target.nameId ||
        target.name_id ||
        source.nameId ||
        source.name_id ||
        gameBaseInfo.nameId ||
        ''
    ).trim(),
    ruleVersion: toSafeNumber(
      target.ruleVersion || target.rule_version || source.ruleVersion || source.rule_version,
      0
    ),
    minVersion: String(target.minVersion || target.min_version || source.minVersion || source.min_version || '').trim(),
    createdAt: String(target.createdAt || target.created_at || source.createdAt || source.created_at || '').trim(),
    updatedAt: String(target.updatedAt || target.updated_at || source.updatedAt || source.updated_at || '').trim(),
    sourceType: String(
      target.sourceType || target.source_type || source.sourceType || source.source_type || 'server'
    ).trim(),
    ruleJson
  }
}

export function useModioRuleConfigPage(options = {}) {
  const routeId = computed(() => normalizeRouteIdentifier(options?.routeId))
  const routeQuery = computed(() => {
    return options?.routeQuery && typeof options.routeQuery === 'object' ? options.routeQuery : {}
  })

  const pageLoading = ref(false)
  const saveLoading = ref(false)
  const cloudRule = ref(null)
  const localRuleOverride = ref(null)
  const currentRule = ref(null)
  const activeProfileSnapshot = ref(null)
  const editorText = ref('')

  const gameBaseInfo = computed(() => {
    const modioGameId = toSafeNumber(routeId.value, 0)
    const nameId = String(routeQuery.value?.nameId || '').trim()
    return {
      modioGameId,
      name: String(routeQuery.value?.name || '').trim() || nameId || routeId.value || uiText('sourceRules.gameFallback', { source: 'Mod.io' }),
      nameId,
      coverImage: String(routeQuery.value?.cover || '').trim(),
      description: String(routeQuery.value?.desc || '').trim(),
      modCount: toSafeNumber(routeQuery.value?.mods, 0),
      profileUrl: String(routeQuery.value?.profileUrl || '').trim(),
      appId: toSafeNumber(routeQuery.value?.appId || routeQuery.value?.steamAppId, 0),
      backendGameId: toSafeNumber(routeQuery.value?.backendGameId || routeQuery.value?.gameId, 0)
    }
  })

  const gameContext = computed(() => {
    const modioGameId = gameBaseInfo.value.modioGameId
    const nameId = gameBaseInfo.value.nameId
    return {
      sourcePlatform: MODIO_SOURCE_PLATFORM,
      gameKey: modioGameId
        ? `${MODIO_SOURCE_PLATFORM}:${modioGameId}`
        : nameId
          ? `${MODIO_SOURCE_PLATFORM}:${nameId}`
          : '',
      gameId:
        toSafeNumber(currentRule.value?.gameId || gameBaseInfo.value.backendGameId, 0) || null,
      nexusGameId: null,
      appId: gameBaseInfo.value.appId || null,
      domainName: nameId,
      gameName: gameBaseInfo.value.name
    }
  })

  const currentRuleSourceText = computed(() => {
    const snapshot = activeProfileSnapshot.value
    if (snapshot?.configNameKey || (snapshot?.sourceType === 'local_override' && ['本地配置', '本地规则'].includes(snapshot?.configName))) return uiText(snapshot.configNameKey || 'ui.localConfiguration')
    if (snapshot?.configName) {
      const configScope = String(snapshot?.configScope || '').trim()
      if (configScope === 'player') {
        return uiText('ui.communityConfigurationValue', { value1: (snapshot.configName) })
      }
      if (configScope === 'official') {
        return uiText('ui.officialConfigurationValue', { value1: (snapshot.configName) })
      }
      return snapshot.configName
    }

    if (localRuleOverride.value) {
      return uiText('ui.localConfiguration')
    }

    if (cloudRule.value) {
      return uiText('dialogs.configDetail.official')
    }

    return uiText('ui.noConfiguration')
  })

  const fallbackOfficialProfile = computed(() => {
    if (!hasModioInstallRuleContent(cloudRule.value)) {
      return null
    }

    const cloudRuleJson =
      cloudRule.value?.ruleJson &&
      typeof cloudRule.value.ruleJson === 'object' &&
      !Array.isArray(cloudRule.value.ruleJson)
        ? cloudRule.value.ruleJson
        : {}
    const installRules = Array.isArray(cloudRuleJson.install_rules)
      ? cloudRuleJson.install_rules
      : Array.isArray(cloudRuleJson.installRules)
        ? cloudRuleJson.installRules
        : []
    const rootDependencies = Array.isArray(cloudRuleJson.default_dependencies)
      ? cloudRuleJson.default_dependencies
      : Array.isArray(cloudRuleJson.defaultDependencies)
        ? cloudRuleJson.defaultDependencies
        : []
    const setupDependencies = Array.isArray(cloudRuleJson?.setup?.default_dependencies)
      ? cloudRuleJson.setup.default_dependencies
      : Array.isArray(cloudRuleJson?.setup?.defaultDependencies)
        ? cloudRuleJson.setup.defaultDependencies
        : []

    return {
      id: null,
      profileKey: `legacy:official:${gameContext.value.gameKey || 'modio:unknown'}`,
      legacyFallback: true,
      configScope: 'official',
      isDefault: true,
      configName: uiText('sourceRules.officialName', { game: gameBaseInfo.value.name }),
      configDesc: uiText('sourceRules.officialDescription', { source: 'Mod.io' }),
      ownerDisplayName: uiText('sourceRules.officialOwner'),
      sourcePlatform: MODIO_SOURCE_PLATFORM,
      gameKey: gameContext.value.gameKey,
      gameId: gameContext.value.gameId,
      nexusGameId: null,
      appId: gameContext.value.appId,
      domainName: gameContext.value.domainName,
      gameName: gameBaseInfo.value.name,
      ruleVersion: toSafeNumber(cloudRule.value?.ruleVersion, 0) || null,
      minClientVersion: String(cloudRule.value?.minVersion || '').trim(),
      installRuleCount: installRules.length,
      dependencyCount: rootDependencies.length + setupDependencies.length,
      updatedAt: String(cloudRule.value?.updatedAt || '').trim(),
      publishedAt: String(cloudRule.value?.createdAt || '').trim(),
      ruleJsonText: buildRuleEditorText(cloudRule.value),
      modTypeTags: [],
      targetPathTags: []
    }
  })

  function applyEffectiveRule() {
    currentRule.value = localRuleOverride.value || cloudRule.value || null
  }

  function buildInstallConfigMatchParams() {
    const modioGameId = gameBaseInfo.value.modioGameId
    return {
      sourcePlatform: MODIO_SOURCE_PLATFORM,
      gameKey:
        routeQuery.value?.gameKey || (modioGameId ? `${MODIO_SOURCE_PLATFORM}:${modioGameId}` : ''),
      gameId: gameBaseInfo.value.backendGameId || null,
      nexusGameId: null,
      domainName: gameBaseInfo.value.nameId,
      appId: gameBaseInfo.value.appId || null
    }
  }

  function hasInstallConfigMatchIdentifier(params = {}) {
    return !!(
      String(params?.gameKey || '').trim() ||
      String(params?.domainName || '').trim() ||
      toSafeNumber(params?.gameId, 0) > 0 ||
      toSafeNumber(params?.appId, 0) > 0
    )
  }

  async function loadLocalRuleCache() {
    const modioGameId = gameBaseInfo.value.modioGameId
    if (!modioGameId) {
      return null
    }

    try {
      const localRule = await ipcRenderer.invoke('modioGetLatestGameRule', {
        modioGameId
      })
      return localRule ? normalizeModioGameRulePayload(localRule, gameBaseInfo.value) : null
    } catch (error) {
      console.warn('[MODIO] 读取本地安装规则缓存失败', error)
      return null
    }
  }

  async function loadMatchedInstallConfigRule() {
    const modioGameId = gameBaseInfo.value.modioGameId
    const params = buildInstallConfigMatchParams()
    if (!hasInstallConfigMatchIdentifier(params)) {
      return null
    }

    try {
      const response = await GET_SHARED_INSTALL_RULE(params)
      const ruleJsonText = String(response?.ruleJsonText || '').trim()
      if (!ruleJsonText) {
        return null
      }

      const normalizedRule = normalizeModioGameRulePayload(
        {
          ...response,
          ruleJsonText,
          modioGameId,
          nameId: gameBaseInfo.value.nameId,
          sourceType: 'server'
        },
        gameBaseInfo.value
      )

      if (!hasModioInstallRuleContent(normalizedRule)) {
        return null
      }



      return normalizedRule
    } catch (error) {
      console.warn('[MODIO] 统一安装配置匹配失败，公共规则当前不可用', error)
      return null
    }
  }



  async function loadCloudRule() { return loadMatchedInstallConfigRule() }

  async function saveLocalRuleOverride(payload = {}) {
    const ruleJson =
      payload?.ruleJson && typeof payload.ruleJson === 'object' && !Array.isArray(payload.ruleJson)
        ? payload.ruleJson
        : createDefaultInstallConfigRuleJson()
    const currentRuleVersion = toSafeNumber(currentRule.value?.ruleVersion, 0)
    const nextRuleVersion = Math.max(toSafeNumber(payload?.ruleVersion, 0), currentRuleVersion + 1, 1)
    const sourceType = String(payload?.sourceType || 'local_override').trim() || 'local_override'
    const result = await invokeInstallWrite('modioSaveGameRuleIfNewer', {
      modioGameId: gameBaseInfo.value.modioGameId,
      gameId: toSafeNumber(currentRule.value?.gameId || payload?.gameId || gameBaseInfo.value.backendGameId, 0),
      nameId: gameBaseInfo.value.nameId,
      ruleVersion: nextRuleVersion,
      ruleJson: toSerializableJsonValue(ruleJson, {}),
      sourceType
    })

    if (!result?.success) {
      throw new Error(String(result?.messageKey ? uiText(result.messageKey, result.messageParams) : result?.message || result?.reason || uiText('ui.couldNotSaveModIoRules')))
    }

    const savedRule = normalizeModioGameRulePayload(
      result?.latest || {
        modioGameId: gameBaseInfo.value.modioGameId,
        gameId: toSafeNumber(payload?.gameId || gameBaseInfo.value.backendGameId, 0),
        nameId: gameBaseInfo.value.nameId,
        ruleVersion: nextRuleVersion,
        ruleJson,
        sourceType
      },
      gameBaseInfo.value
    )

    localRuleOverride.value = isLocalRuleSourceType(savedRule.sourceType) ? savedRule : null
    currentRule.value = savedRule
    editorText.value = buildRuleEditorText(currentRule.value)
    return savedRule
  }

  function buildEditorSavePayload(validation) {
    const cloudRuleSignature = buildRuleSignature(cloudRule.value?.ruleJson)
    const editorSignature = buildRuleSignature(validation.parsed)
    const isSameAsCloudRule = !!cloudRuleSignature && cloudRuleSignature === editorSignature
    return {
      ruleVersion: isSameAsCloudRule
        ? toSafeNumber(cloudRule.value?.ruleVersion, 0)
        : toSafeNumber(currentRule.value?.ruleVersion, 0),
      ruleJson: validation.parsed,
      sourceType: 'local_override'
    }
  }
const { initializePage, saveEditorRule, applyInstallConfigProfile, useOfficialRule } =
  useCompiledSourceRuleActions({
    pageLoading,
    saveLoading,
    activeProfileSnapshot,
    editorText,
    currentRule,
    cloudRule,
    gameContext,
      loadSnapshot: profileSnapshotStorage.load,
      persistSnapshot: profileSnapshotStorage.persist,
      buildEditorText: buildRuleEditorText,
      validateEditorText: validateRuleEditorText,
    loadRules: async () => {
      const remoteRule = await loadCloudRule()
      const cachedRule = await loadLocalRuleCache()
      cloudRule.value = remoteRule
      localRuleOverride.value =
        cachedRule && isLocalRuleSourceType(cachedRule.sourceType) ? cachedRule : null
      applyEffectiveRule(cachedRule)
    },
    saveOverride: saveLocalRuleOverride,
    buildEditorSavePayload,
    compileProfileRule: (text) => compileInstallRuleJson(parseInstallRuleJsonText(text)),
    buildProfileSavePayload: ({ ruleVersion, compiledRule, profile, detail, configScope }) => ({
      ruleVersion,
      ruleJson: compiledRule,
      gameId: toSafeNumber(
        detail?.gameId || profile?.gameId || gameBaseInfo.value.backendGameId,
        0
      ),
      sourceType: configScope === 'player' ? 'player_profile' : 'official_profile'
    }),
    buildOfficialSavePayload: () => ({
      ruleVersion: toSafeNumber(cloudRule.value?.ruleVersion, 0),
      ruleJson: cloudRule.value?.ruleJson || {},
      gameId: toSafeNumber(cloudRule.value?.gameId || gameBaseInfo.value.backendGameId, 0),
      sourceType: 'official_profile'
    }),
    officialSnapshot: (savedRule) => ({
      id: null,
      profileKey: `legacy:official:${gameContext.value.gameKey}`,
      configName: uiText('sourceRules.officialName', { game: gameBaseInfo.value.name }),
      configScope: 'official',
      ownerDisplayName: uiText('sourceRules.officialOwner'),
      ruleVersion: toSafeNumber(savedRule?.ruleVersion, 0),
      sourceType: 'official_profile'
    }),
    localNameKey: 'ui.localConfiguration',
    noOfficialKey: 'ui.noOfficialConfigurationIsAvailable'
  })

  return {
    pageLoading,
    saveLoading,
    cloudRule,
    localRuleOverride,
    currentRule,
    activeProfileSnapshot,
    editorText,
    gameBaseInfo,
    gameContext,
    currentRuleSourceText,
    fallbackOfficialProfile,
    hasCloudRule: computed(() => hasModioInstallRuleContent(cloudRule.value)),
    hasLocalOverride: computed(() => {
      return String(activeProfileSnapshot.value?.sourceType || '').trim() === 'local_override'
    }),
    currentRuleJsonText: computed(() => buildRuleEditorText(currentRule.value)),
    initializePage,
    saveEditorRule,
    applyInstallConfigProfile,
    useOfficialRule
  }
}
