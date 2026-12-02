import { useCompiledSourceRuleActions } from '../source/useCompiledSourceRuleActions.js'
import { toSafeNumber } from '../../../../../shared/utils/values.js'
import { clientI18n } from '../../../i18n/index.js'
const uiText = (key, params) => clientI18n.i18n.global.t(key, params)
import { describeSharedRuleFailure, sharedRuleError } from '../../../../../shared/installation/shared-install-rule.js'
import { computed, ref } from 'vue'
import ipcRenderer, { invokeInstallWrite } from '@renderer/common/ipcRenderer.js'
import {
  GET_SHARED_INSTALL_RULE,
} from '@renderer/api/modules/game.js'
import {
  compileInstallRuleJson as compileNexusRuleJson,
  parseInstallRuleJsonText as parseNexusRuleJsonText
} from '../../../../../shared/installation/install-rule-compiler.js'
import {
  buildRuleEditorText,
  createProfileSnapshotStorage,
  normalizeRouteIdentifier,
  stringifyRuleJson,
  toSerializableJsonValue,
  validateRuleEditorText
} from '../source/install-config-rule-utils.js'

// 旧版本把当前方案存在 nexus-active-install-config-profile 前缀下，读取时回退。
const profileSnapshotStorage = createProfileSnapshotStorage({
  sourcePlatform: 'nexus',
  legacyPrefix: 'nexus-active-install-config-profile',
  resolveGameKey: (source) =>
    String(source?.gameKey || '').trim() ||
    String(source?.domainName || '')
      .trim()
      .toLowerCase() ||
    (toSafeNumber(source?.nexusGameId, 0) > 0
      ? `nexusGameId:${toSafeNumber(source?.nexusGameId, 0)}`
      : '') ||
    (toSafeNumber(source?.gameId, 0) > 0 ? `gameId:${toSafeNumber(source?.gameId, 0)}` : '')
})

function buildNexusRuleSignature(ruleVersion = 0, ruleJson = '') {
  const text = stringifyRuleJson(ruleJson)
  if (!text) {
    return ''
  }
  return `${toSafeNumber(ruleVersion, 0)}::${text}`
}

function hasNexusRuleContent(rule = null) {
  const ruleJson =
    rule?.ruleJson && typeof rule.ruleJson === 'object' && !Array.isArray(rule.ruleJson)
      ? rule.ruleJson
      : null
  return !!ruleJson && Object.keys(ruleJson).length > 0
}

function normalizeNexusGameRulePayload(rawPayload = {}, gameBaseInfo = {}) {
  const source = rawPayload && typeof rawPayload === 'object' ? rawPayload : {}
  const nestedRule =
    (source.rule && typeof source.rule === 'object' && !Array.isArray(source.rule)
      ? source.rule
      : null) ||
    (source.latest && typeof source.latest === 'object' && !Array.isArray(source.latest)
      ? source.latest
      : null) ||
    (source.data && typeof source.data === 'object' && !Array.isArray(source.data)
      ? source.data
      : null)
  const target = nestedRule || source

  const rawRuleJson =
    target.ruleJson ??
    target.rule_json ??
    source.ruleJson ??
    source.rule_json ??
    target.ruleJsonText ??
    target.rule_json_text ??
    source.ruleJsonText ??
    source.rule_json_text ??
    target.ruleBody ??
    target.content ??
    source.content ??
    target.config ??
    source.config ??
    (target.game_detect || target.gameDetect || target.install_rules || target.installRules
      ? target
      : {})

  let ruleJson = {}
  if (rawRuleJson && typeof rawRuleJson === 'object' && !Array.isArray(rawRuleJson)) {
    ruleJson = compileNexusRuleJson(rawRuleJson)
  } else {
    ruleJson = compileNexusRuleJson(parseNexusRuleJsonText(rawRuleJson))
  }

  return {
      ...target,
    id: toSafeNumber(target.id || source.id, 0),
    nexusGameId: toSafeNumber(target.nexusGameId || target.nexus_game_id || source.nexusGameId || source.nexus_game_id, 0),
    gameId: toSafeNumber(target.gameId || target.game_id || source.gameId || source.game_id, 0),
    steamAppId: toSafeNumber(
      target.appId ||
        target.app_id ||
        target.steamAppId ||
        target.steam_app_id ||
        source.appId ||
        source.app_id ||
        source.steamAppId ||
        source.steam_app_id,
      0
    ),
    ruleVersion: toSafeNumber(target.ruleVersion || target.rule_version || source.ruleVersion || source.rule_version, 0),
    minVersion: String(target.minVersion || target.min_version || source.minVersion || source.min_version || '').trim(),
    createdAt: String(target.createdAt || target.created_at || source.createdAt || source.created_at || '').trim(),
    updatedAt: String(target.updatedAt || target.updated_at || source.updatedAt || source.updated_at || '').trim(),
    gameName: String(target.gameName || target.game_name || target.name || source.gameName || gameBaseInfo.name || '').trim(),
    coverImage: String(target.coverImage || target.cover_image || source.coverImage || gameBaseInfo.coverImage || '').trim(),
    domainName: String(target.domainName || target.domain_name || source.domainName || gameBaseInfo.domainName || '').trim(),
    sourceType: String(target.sourceType || source.sourceType || 'local').trim() || 'local',
    baseRuleVersion: toSafeNumber(target.baseRuleVersion || target.base_rule_version || 0, 0),
    baseRuleJson: target.baseRuleJson || target.base_rule_json || {},
    dismissedRuleVersion: toSafeNumber(target.dismissedRuleVersion || target.dismissed_rule_version || 0, 0),
    dismissedRuleJson: target.dismissedRuleJson || target.dismissed_rule_json || {},
    ruleJson
  }
}

export function useNexusRuleConfigPage(options = {}) {
  const routeId = computed(() => normalizeRouteIdentifier(options?.routeId))
  const routeQuery = computed(() => {
    return options?.routeQuery && typeof options.routeQuery === 'object' ? options.routeQuery : {}
  })

  const pageLoading = ref(false)
  const saveLoading = ref(false)
  const cloudRule = ref(null)
  const cloudRuleFailure = ref(null)
  const localRuleOverride = ref(null)
  const currentRule = ref(null)
  const activeProfileSnapshot = ref(null)
  const editorText = ref('')

  const gameBaseInfo = computed(() => {
    return {
      domainName: routeId.value,
      name: String(routeQuery.value?.name || '').trim() || routeId.value || uiText('sourceRules.gameFallback', { source: 'Nexus' }),
      coverImage: String(routeQuery.value?.cover || '').trim(),
      nexusGameId: toSafeNumber(routeQuery.value?.nexusGameId, 0),
      backendGameId: toSafeNumber(routeQuery.value?.backendGameId || routeQuery.value?.gameId, 0),
      appId: toSafeNumber(routeQuery.value?.appId || routeQuery.value?.steamAppId, 0)
    }
  })

  const gameContext = computed(() => {
    return {
      sourcePlatform: 'nexus',
      gameKey: routeId.value ? `nexus:${routeId.value}` : '',
      gameId: gameBaseInfo.value.backendGameId || null,
      nexusGameId: gameBaseInfo.value.nexusGameId || null,
      appId: gameBaseInfo.value.appId || null,
      domainName: routeId.value,
      gameName: gameBaseInfo.value.name
    }
  })

  const currentRuleSourceText = computed(() => {
    if (!localRuleOverride.value && !cloudRule.value && cloudRuleFailure.value) {
      return cloudRuleFailure.value.label
    }
    const snapshot = activeProfileSnapshot.value
    if (snapshot?.configNameKey || (snapshot?.sourceType === 'local_override' && ['本地配置', '本地规则'].includes(snapshot?.configName))) return uiText(snapshot.configNameKey || 'ui.localRules')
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
      return uiText('ui.localRules')
    }

    if (cloudRule.value) {
      return uiText('ui.officialRules')
    }

    return cloudRuleFailure.value?.label || uiText('ui.noRulesConfigured')
  })

  const fallbackOfficialProfile = computed(() => {
    if (!hasNexusRuleContent(cloudRule.value)) {
      return null
    }

    const cloudRuleJson =
      cloudRule.value?.ruleJson &&
      typeof cloudRule.value.ruleJson === 'object' &&
      !Array.isArray(cloudRule.value.ruleJson)
        ? cloudRule.value.ruleJson
        : {}
    const installRules = Array.isArray(cloudRuleJson?.install_rules) ? cloudRuleJson.install_rules : []

    return {
      id: null,
      profileKey: `legacy:official:${gameContext.value.gameKey}`,
      legacyFallback: true,
      configScope: 'official',
      isDefault: true,
      configName: uiText('sourceRules.officialName', { game: gameBaseInfo.value.name }),
      configDesc: uiText('sourceRules.officialDescription', { source: 'Nexus' }),
      ownerDisplayName: uiText('sourceRules.officialOwner'),
      sourcePlatform: 'nexus',
      gameKey: gameContext.value.gameKey,
      gameId: gameBaseInfo.value.backendGameId || null,
      nexusGameId: gameBaseInfo.value.nexusGameId || null,
      appId: gameBaseInfo.value.appId || null,
      domainName: routeId.value,
      gameName: gameBaseInfo.value.name,
      ruleVersion: toSafeNumber(cloudRule.value?.ruleVersion, 0) || null,
      minClientVersion: String(cloudRule.value?.minVersion || '').trim(),
      installRuleCount: installRules.length,
      updatedAt: String(cloudRule.value?.updatedAt || '').trim(),
      publishedAt: String(cloudRule.value?.createdAt || '').trim(),
      ruleJsonText: buildRuleEditorText(cloudRule.value)
    }
  })

  function applyEffectiveRule() {
    currentRule.value = localRuleOverride.value || cloudRule.value || null
  }

  function buildInstallConfigMatchParams() {
    const nexusGameId = gameBaseInfo.value.nexusGameId
    return {
      sourcePlatform: 'nexus',
      gameKey: routeQuery.value?.gameKey || (nexusGameId > 0 ? `nexus:${nexusGameId}` : ''),
      gameId: gameBaseInfo.value.backendGameId || null,
      nexusGameId: nexusGameId || null,
      domainName: routeId.value,
      appId: gameBaseInfo.value.appId || null
    }
  }

  function hasInstallConfigMatchIdentifier(params = {}) {
    return !!(
      String(params?.gameKey || '').trim() ||
      String(params?.domainName || '').trim() ||
      toSafeNumber(params?.nexusGameId, 0) > 0 ||
      toSafeNumber(params?.gameId, 0) > 0 ||
      toSafeNumber(params?.appId, 0) > 0
    )
  }

  async function loadLocalRuleOverride() {
    if (!routeId.value && !gameBaseInfo.value.nexusGameId) {
      return null
    }

    try {
      const localRule = await ipcRenderer.invoke('nexusGetGameRuleOverride', {
        domainName: routeId.value,
        nexusGameId: gameBaseInfo.value.nexusGameId
      })
      return localRule ? normalizeNexusGameRulePayload(localRule, gameBaseInfo.value) : null
    } catch (error) {
      console.error('[NEXUS] 读取本地规则配置失败', error)
      return null
    }
  }

  async function loadMatchedInstallConfigRule() {
    cloudRuleFailure.value = null
    const params = buildInstallConfigMatchParams()
    if (!hasInstallConfigMatchIdentifier(params)) {
      cloudRuleFailure.value = describeSharedRuleFailure(sharedRuleError('IDENTITY_MISSING', '当前页面缺少来源游戏标识'))
      return null
    }

    try {
      const response = await GET_SHARED_INSTALL_RULE(params)
      const ruleJsonText = String(response?.ruleJsonText || '').trim()
      if (!ruleJsonText) {
        throw sharedRuleError('INVALID_RESPONSE', '公共规则响应缺少正文')
      }

      const normalizedRule = normalizeNexusGameRulePayload(
        {
          ...response,
          ruleJsonText,
          minVersion: response?.minClientVersion,
          sourceType: 'server'
        },
        gameBaseInfo.value
      )

      if (!hasNexusRuleContent(normalizedRule)) {
        throw sharedRuleError('INVALID_RESPONSE', '公共文档没有可用的安装规则')
      }



      return normalizedRule
    } catch (error) {
      cloudRuleFailure.value = describeSharedRuleFailure(error)
      console.warn('[NEXUS] 统一安装配置匹配失败，公共规则当前不可用', error)
      return null
    }
  }



  async function loadCloudRule() { return loadMatchedInstallConfigRule() }

  async function saveLocalRuleOverride(payload = {}) {
    const serializedPayload = {
      domainName: routeId.value,
      nexusGameId: gameBaseInfo.value.nexusGameId,
      gameId: gameBaseInfo.value.backendGameId,
      appId: gameBaseInfo.value.appId,
      sourceType: 'local_override',
      ...payload,
      ruleJson: toSerializableJsonValue(payload?.ruleJson, {}),
      baseRuleJson: toSerializableJsonValue(payload?.baseRuleJson, {}),
      dismissedRuleJson: toSerializableJsonValue(payload?.dismissedRuleJson, {})
    }

    const result = await invokeInstallWrite('nexusUpsertGameRuleOverride', serializedPayload)

    if (!result?.success || !result?.override) {
      throw new Error(
        result?.messageKey
          ? uiText(result.messageKey, result.messageParams)
          : result?.message || result?.reason || uiText('ui.saveFailed')
      )
    }

    localRuleOverride.value = normalizeNexusGameRulePayload(result.override, gameBaseInfo.value)
    applyEffectiveRule()
    editorText.value = buildRuleEditorText(currentRule.value)
    return localRuleOverride.value
  }

  function buildEditorSavePayload(validation) {
    const cloudRuleSignature = buildNexusRuleSignature(0, cloudRule.value?.ruleJson)
    const editorSignature = buildNexusRuleSignature(0, validation.parsed)
    const existingLocalRule = localRuleOverride.value
    const isSameAsCloudRule = !!cloudRuleSignature && cloudRuleSignature === editorSignature
    return {
      ruleVersion: isSameAsCloudRule
        ? toSafeNumber(cloudRule.value?.ruleVersion, 0)
        : existingLocalRule
          ? toSafeNumber(existingLocalRule.ruleVersion, 0)
          : toSafeNumber(cloudRule.value?.ruleVersion, 0),
      ruleJson: validation.parsed,
      baseRuleVersion: isSameAsCloudRule
        ? toSafeNumber(cloudRule.value?.ruleVersion, 0)
        : existingLocalRule
          ? toSafeNumber(existingLocalRule.baseRuleVersion, 0)
          : toSafeNumber(cloudRule.value?.ruleVersion, 0),
      baseRuleJson: isSameAsCloudRule
        ? cloudRule.value?.ruleJson || {}
        : existingLocalRule
          ? existingLocalRule.baseRuleJson || ''
          : cloudRule.value?.ruleJson || {},
      dismissedRuleVersion: isSameAsCloudRule
        ? toSafeNumber(cloudRule.value?.ruleVersion, 0)
        : existingLocalRule
          ? toSafeNumber(existingLocalRule.dismissedRuleVersion, 0)
          : toSafeNumber(cloudRule.value?.ruleVersion, 0),
      dismissedRuleJson: isSameAsCloudRule
        ? cloudRule.value?.ruleJson || {}
        : existingLocalRule
          ? existingLocalRule.dismissedRuleJson || ''
          : cloudRule.value?.ruleJson || {}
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
      const [localRule, remoteRule] = await Promise.all([loadLocalRuleOverride(), loadCloudRule()])
      localRuleOverride.value = localRule
      cloudRule.value = remoteRule
      applyEffectiveRule()
    },
    saveOverride: saveLocalRuleOverride,
    buildEditorSavePayload,
    compileProfileRule: (text) => compileNexusRuleJson(parseNexusRuleJsonText(text)),
    buildProfileSavePayload: ({ ruleVersion, compiledRule }) => ({
      ruleVersion,
      ruleJson: compiledRule,
      baseRuleVersion: ruleVersion,
      baseRuleJson: compiledRule,
      dismissedRuleVersion: ruleVersion,
      dismissedRuleJson: compiledRule
    }),
    buildOfficialSavePayload: () => ({
      ruleVersion: toSafeNumber(cloudRule.value?.ruleVersion, 0),
      ruleJson: cloudRule.value?.ruleJson || {},
      baseRuleVersion: toSafeNumber(cloudRule.value?.ruleVersion, 0),
      baseRuleJson: cloudRule.value?.ruleJson || {},
      dismissedRuleVersion: toSafeNumber(cloudRule.value?.ruleVersion, 0),
      dismissedRuleJson: cloudRule.value?.ruleJson || {}
    }),
    officialSnapshot: () => ({
      id: null,
      profileKey: `legacy:official:${gameContext.value.gameKey}`,
      configName: uiText('sourceRules.officialName', { game: gameBaseInfo.value.name }),
      configScope: 'official',
      ownerDisplayName: uiText('sourceRules.officialOwner'),
      ruleVersion: toSafeNumber(cloudRule.value?.ruleVersion, 0),
      sourceType: 'official_profile'
    }),
    localNameKey: 'ui.localRules',
    noOfficialKey: 'ui.noOfficialRulesAreAvailable'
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
    hasCloudRule: computed(() => hasNexusRuleContent(cloudRule.value)),
    hasLocalOverride: computed(() => !!localRuleOverride.value),
    currentRuleJsonText: computed(() => buildRuleEditorText(currentRule.value)),
    initializePage,
    saveEditorRule,
    applyInstallConfigProfile,
    useOfficialRule
  }
}
