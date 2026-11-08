import { computed, ref } from 'vue'
import storage from '@renderer/common/storage.js'
import { clientI18n } from '@renderer/i18n/index.js'
import { GET_SHARED_INSTALL_RULE } from '@renderer/api/modules/game.js'
import { validateInstallConfigRuleJsonText } from '@views/game/nexus/nexus-config-profile-utils.js'
import { toSafeNumber } from '../../../../../shared/utils/values.js'
import {
  ACTIVE_INSTALL_CONFIG_PROFILE_STORAGE_PREFIX,
  normalizeRouteIdentifier
} from './install-config-rule-utils.js'
const uiText = (key, params) => clientI18n.i18n.global.t(key, params)

export function createStoredSourceRuleConfig(adapter) {
  const sourcePlatform = adapter.sourcePlatform
  function buildEditorText(rule = null) {
    const ruleJson =
      rule?.ruleJson && typeof rule.ruleJson === 'object' && !Array.isArray(rule.ruleJson)
        ? rule.ruleJson
        : adapter.createDefaultRule()
    return JSON.stringify(ruleJson, null, 2)
  }

  function hasRuleContent(rule = null) {
    const ruleJson =
      rule?.ruleJson && typeof rule.ruleJson === 'object' && !Array.isArray(rule.ruleJson)
        ? rule.ruleJson
        : null
    const installRules = Array.isArray(ruleJson?.install_rules)
      ? ruleJson.install_rules
      : Array.isArray(ruleJson?.installRules)
        ? ruleJson.installRules
        : []
    return !!ruleJson && installRules.length > 0
  }

  function normalizeStoredSnapshot(snapshot = null) {
    if (!snapshot || typeof snapshot !== 'object') {
      return null
    }

    const configName = String(snapshot?.configName || '').trim()
    const ruleJsonText = String(snapshot?.ruleJsonText || '').trim()
    if (!configName && !ruleJsonText) {
      return null
    }

    return {
      id: Number(snapshot?.id || 0) || null,
      profileKey: String(snapshot?.profileKey || '').trim(),
      configName,
      configNameKey: String(snapshot.configNameKey || ''),
      configScope: String(snapshot?.configScope || '').trim(),
      ownerDisplayName: String(snapshot?.ownerDisplayName || '').trim(),
      ruleVersion: toSafeNumber(snapshot?.ruleVersion, 0),
      sourceType: String(snapshot?.sourceType || '').trim(),
      ruleJsonText
    }
  }

  function resolveStorageKey(context = {}) {
    const gameKey = String(context?.gameKey || '').trim()
    return gameKey
      ? `${ACTIVE_INSTALL_CONFIG_PROFILE_STORAGE_PREFIX}:${sourcePlatform}:${gameKey}`
      : ''
  }

  function loadStoredSnapshot(context = {}) {
    const storageKey = resolveStorageKey(context)
    if (!storageKey) {
      return null
    }
    return normalizeStoredSnapshot(storage.local.get(storageKey))
  }

  function persistSnapshot(snapshot = null, context = {}) {
    const storageKey = resolveStorageKey(context)
    const normalizedSnapshot = normalizeStoredSnapshot(snapshot)
    if (!storageKey) {
      return normalizedSnapshot
    }
    if (normalizedSnapshot) {
      storage.local.set(storageKey, normalizedSnapshot)
    } else {
      storage.local.remove(storageKey)
    }
    return normalizedSnapshot
  }

  function normalizeProfile(profile = {}) {
    const source = profile && typeof profile === 'object' ? profile : {}
    const rawRuleJsonText = String(source?.ruleJsonText || '').trim()
    const validation = rawRuleJsonText ? validateInstallConfigRuleJsonText(rawRuleJsonText) : null
    const ruleJson =
      validation?.valid && validation.parsed
        ? validation.parsed
        : source?.ruleJson && typeof source.ruleJson === 'object' && !Array.isArray(source.ruleJson)
          ? source.ruleJson
          : {}

    return {
      ...source,
      sourcePlatform: sourcePlatform,
      sourceType: String(source?.sourceType || 'server').trim() || 'server',
      gameId: toSafeNumber(source?.gameId, 0),
      appId: toSafeNumber(source?.appId, 0),
      ruleVersion: toSafeNumber(source?.ruleVersion, 0),
      ruleJson,
      ruleJsonText: rawRuleJsonText || (ruleJson ? JSON.stringify(ruleJson, null, 2) : '')
    }
  }

  function validateEditorText(text = '') {
    return validateInstallConfigRuleJsonText(text)
  }

  function usePage(options = {}) {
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

    const gameBaseInfo = computed(() => adapter.gameBaseInfo(routeId.value, routeQuery.value))

    const gameContext = computed(() =>
      adapter.gameContext(routeId.value, routeQuery.value, gameBaseInfo.value)
    )

    const currentRuleSourceText = computed(() => {
      const snapshot = activeProfileSnapshot.value
      if (
        snapshot?.configNameKey ||
        (snapshot?.sourceType === 'local_override' && snapshot?.configName === '本地配置')
      )
        return uiText(snapshot.configNameKey || 'ui.localConfiguration')
      if (snapshot?.configName) {
        if (snapshot.configScope === 'player') {
          return uiText('ui.communityConfigurationValue', { value1: snapshot.configName })
        }
        if (snapshot.configScope === 'official') {
          return uiText('ui.officialConfigurationValue', { value1: snapshot.configName })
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
      if (!hasRuleContent(cloudRule.value)) {
        return null
      }
      const cloudRuleJson = cloudRule.value.ruleJson || {}
      const installRules = Array.isArray(cloudRuleJson.install_rules)
        ? cloudRuleJson.install_rules
        : Array.isArray(cloudRuleJson.installRules)
          ? cloudRuleJson.installRules
          : []
      return {
        ...cloudRule.value,
        profileKey: `legacy:official:${gameContext.value.gameKey}`,
        configScope: 'official',
        isDefault: true,
        configName:
          cloudRule.value.configName ||
          uiText('sourceRules.officialName', { game: gameBaseInfo.value.name }),
        configDesc:
          cloudRule.value.configDesc ||
          uiText('sourceRules.officialDescription', { source: adapter.label }),
        ownerDisplayName: uiText('sourceRules.officialOwner'),
        installRuleCount: Number(cloudRule.value.installRuleCount || installRules.length || 0),
        ruleJsonText: buildEditorText(cloudRule.value)
      }
    })

    async function loadCloudRule() {
      const profile = await GET_SHARED_INSTALL_RULE({
        sourcePlatform: sourcePlatform,
        gameKey: routeQuery.value?.gameKey || gameContext.value.gameKey,
        gameId: gameContext.value.gameId,
        domainName: gameContext.value.domainName,
        appId: gameContext.value.appId
      })
      const normalizedProfile = normalizeProfile(profile)
      if (hasRuleContent(normalizedProfile)) {
        return normalizedProfile
      }
      return null
    }

    async function initializePage() {
      pageLoading.value = true
      try {
        activeProfileSnapshot.value = loadStoredSnapshot(gameContext.value)
        const storedValidation = validateInstallConfigRuleJsonText(
          activeProfileSnapshot.value?.ruleJsonText || ''
        )
        const privateSnapshot = ['local_override', 'player', 'player_profile', 'local'].includes(
          activeProfileSnapshot.value?.sourceType || activeProfileSnapshot.value?.configScope
        )
        localRuleOverride.value =
          storedValidation.valid && privateSnapshot
            ? normalizeProfile({
                ...activeProfileSnapshot.value,
                sourceType: activeProfileSnapshot.value?.sourceType || 'local_override',
                ruleJsonText: activeProfileSnapshot.value.ruleJsonText
              })
            : null
        cloudRule.value = null
        try {
          cloudRule.value = await loadCloudRule()
        } catch (error) {
          console.warn('[来源规则] 公共规则暂不可用，保留私人配置', error)
        }
        currentRule.value = localRuleOverride.value || cloudRule.value || null
        editorText.value = buildEditorText(currentRule.value)
      } finally {
        pageLoading.value = false
      }
    }

    async function saveEditorRule() {
      if (saveLoading.value) {
        return null
      }

      const validation = validateInstallConfigRuleJsonText(editorText.value)
      if (!validation.valid) {
        throw new Error(validation.message || uiText('ui.fixTheConfigurationFirst'))
      }

      saveLoading.value = true
      try {
        localRuleOverride.value = normalizeProfile({
          configName: uiText('ui.localConfiguration'),
          configNameKey: 'ui.localConfiguration',
          configScope: 'local_override',
          sourceType: 'local_override',
          ruleVersion: Number(currentRule.value?.ruleVersion || 0),
          ruleJsonText: validation.formattedText
        })
        currentRule.value = localRuleOverride.value
        activeProfileSnapshot.value = persistSnapshot(
          {
            id: null,
            profileKey: '',
            configName: uiText('ui.localConfiguration'),
            configNameKey: 'ui.localConfiguration',
            configScope: 'local_override',
            ruleVersion: localRuleOverride.value.ruleVersion,
            sourceType: 'local_override',
            ruleJsonText: validation.formattedText
          },
          gameContext.value
        )
        editorText.value = validation.formattedText
        return localRuleOverride.value
      } finally {
        saveLoading.value = false
      }
    }

    async function applyInstallConfigProfile(payload = {}) {
      const profile = payload?.profile && typeof payload.profile === 'object' ? payload.profile : {}
      const detail = payload?.detail && typeof payload.detail === 'object' ? payload.detail : {}
      const ruleJsonText = String(detail?.ruleJsonText || '').trim()
      const validation = validateInstallConfigRuleJsonText(ruleJsonText)
      if (!validation.valid) {
        throw new Error(validation.message || uiText('ui.theConfigurationIsEmptyAndCannotBeUsed'))
      }

      const configScope = String(profile?.configScope || detail?.configScope || '').trim()
      const ruleVersion = toSafeNumber(detail?.ruleVersion || profile?.ruleVersion, 0)
      currentRule.value = normalizeProfile({
        ...detail,
        ...profile,
        ruleVersion,
        sourceType: configScope === 'player' ? 'player_profile' : 'official_profile',
        ruleJsonText: validation.formattedText
      })
      localRuleOverride.value = currentRule.value
      activeProfileSnapshot.value = persistSnapshot(
        {
          id: Number(profile?.id || detail?.id || 0) || null,
          profileKey: String(profile?.profileKey || '').trim(),
          configName: String(profile?.configName || detail?.configName || '').trim(),
          configScope,
          ownerDisplayName: String(
            profile?.ownerDisplayName || detail?.ownerDisplayName || ''
          ).trim(),
          ruleVersion,
          sourceType: configScope === 'player' ? 'player_profile' : 'official_profile',
          ruleJsonText: validation.formattedText
        },
        gameContext.value
      )
      editorText.value = validation.formattedText
    }

    async function useOfficialRule() {
      if (!cloudRule.value) {
        throw new Error(uiText('ui.noOfficialConfigurationIsAvailable'))
      }
      await applyInstallConfigProfile({
        profile: {
          ...cloudRule.value,
          profileKey: `legacy:official:${gameContext.value.gameKey}`,
          configScope: 'official',
          configName:
            cloudRule.value.configName ||
            uiText('sourceRules.officialName', { game: gameBaseInfo.value.name })
        },
        detail: {
          ...cloudRule.value,
          ruleJsonText: buildEditorText(cloudRule.value)
        }
      })
    }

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
      hasCloudRule: computed(() => hasRuleContent(cloudRule.value)),
      hasLocalOverride: computed(() => !!localRuleOverride.value),
      currentRuleJsonText: computed(() => buildEditorText(currentRule.value)),
      initializePage,
      saveEditorRule,
      applyInstallConfigProfile,
      useOfficialRule
    }
  }

  function loadPrivateRule(context) {
    const snapshot = loadStoredSnapshot(context)
    if (
      !['local_override', 'player', 'player_profile', 'local'].includes(
        snapshot?.sourceType || snapshot?.configScope
      )
    )
      return null
    const validation = validateInstallConfigRuleJsonText(snapshot.ruleJsonText)
    return validation.valid
      ? normalizeProfile({
          ...snapshot,
          sourceType: snapshot.sourceType || 'local_override',
          ruleJsonText: validation.formattedText
        })
      : null
  }
  return { usePage, loadPrivateRule, validateEditorText }
}
