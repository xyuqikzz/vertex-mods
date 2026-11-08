import { clientI18n } from '../../../i18n/index.js'
import { toSafeNumber } from '../../../../../shared/utils/values.js'

const t = (key, params) => clientI18n.i18n.global.t(key, params)

// 编译和持久化协议由来源适配；加载态、校验及配置快照由这里统一编排。
export function useCompiledSourceRuleActions(adapter) {
  const {
    pageLoading,
    saveLoading,
    activeProfileSnapshot,
    editorText,
    currentRule,
    cloudRule,
    gameContext
  } = adapter
  const persist = (snapshot) => {
    activeProfileSnapshot.value = adapter.persistSnapshot(snapshot, gameContext.value)
  }
  async function initializePage() {
    pageLoading.value = true
    try {
      activeProfileSnapshot.value = adapter.loadSnapshot(gameContext.value)
      await adapter.loadRules()
      editorText.value = adapter.buildEditorText(currentRule.value)
    } finally {
      pageLoading.value = false
    }
  }
  async function saveEditorRule() {
    if (saveLoading.value) return null
    const validation = adapter.validateEditorText(editorText.value)
    if (!validation.valid) throw new Error(validation.message || t('ui.fixTheConfigurationFirst'))
    saveLoading.value = true
    try {
      const saved = await adapter.saveOverride(adapter.buildEditorSavePayload(validation))
      persist({
        id: null,
        profileKey: '',
        configName: t(adapter.localNameKey),
        configNameKey: adapter.localNameKey,
        configScope: 'local_override',
        ownerDisplayName: '',
        ruleVersion: toSafeNumber(saved?.ruleVersion, 0),
        sourceType: 'local_override'
      })
      return saved
    } finally {
      saveLoading.value = false
    }
  }
  async function applyInstallConfigProfile(payload = {}) {
    if (saveLoading.value) return
    const profile = payload?.profile && typeof payload.profile === 'object' ? payload.profile : {}
    const detail = payload?.detail && typeof payload.detail === 'object' ? payload.detail : {}
    const text = String(detail.ruleJsonText || '').trim()
    if (!text) throw new Error(t('ui.theConfigurationIsEmptyAndCannotBeUsed'))
    const compiledRule = adapter.compileProfileRule(text)
    const ruleVersion = toSafeNumber(detail.ruleVersion || profile.ruleVersion, 0)
    const configScope = String(profile.configScope || detail.configScope || '').trim()
    saveLoading.value = true
    try {
      await adapter.saveOverride(
        adapter.buildProfileSavePayload({ profile, detail, compiledRule, ruleVersion, configScope })
      )
      persist({
        id: Number(profile.id || detail.id || 0) || null,
        profileKey: String(profile.profileKey || '').trim(),
        configName: String(profile.configName || detail.configName || '').trim(),
        configScope,
        ownerDisplayName: String(profile.ownerDisplayName || detail.ownerDisplayName || '').trim(),
        ruleVersion,
        sourceType: configScope === 'player' ? 'player_profile' : 'official_profile'
      })
      editorText.value = adapter.buildEditorText(currentRule.value)
    } finally {
      saveLoading.value = false
    }
  }
  async function useOfficialRule() {
    if (saveLoading.value) return
    if (!cloudRule.value) throw new Error(t(adapter.noOfficialKey))
    saveLoading.value = true
    try {
      const savedRule = await adapter.saveOverride(adapter.buildOfficialSavePayload())
      persist(adapter.officialSnapshot(savedRule))
    } finally {
      saveLoading.value = false
    }
  }
  return { initializePage, saveEditorRule, applyInstallConfigProfile, useOfficialRule }
}
