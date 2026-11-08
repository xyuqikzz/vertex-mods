// 安装规则配置页（Mod.io / Nexus / Ficsit / VaM-Hub）共用的纯函数：路由标识、规则 JSON、编辑器校验、
// 当前方案快照的本地存储。游戏标识、规则解析、保存协议由各来源自己处理。
import storage from '@renderer/common/storage.js'
import { clientI18n } from '@renderer/i18n/index.js'
import { toSafeNumber } from '../../../../../shared/utils/values.js'
import { resolveJsonErrorMessageKey } from '../../../../../shared/installation/json-error-message.js'
import {
  createDefaultInstallConfigRuleJson,
  validateInstallConfigRuleObject
} from '../nexus/nexus-config-profile-utils.js'

const uiText = (key, params) => clientI18n.i18n.global.t(key, params)

// 与各来源列表页共用同一前缀，改动会让已保存的方案选择失效。
export const ACTIVE_INSTALL_CONFIG_PROFILE_STORAGE_PREFIX = 'active-install-config-profile'

export function normalizeRouteIdentifier(routeId = '') {
  const raw = String(routeId || '').trim()
  if (!raw) {
    return ''
  }
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

export function toSerializableJsonValue(value, fallbackValue = {}) {
  try {
    return JSON.parse(JSON.stringify(value ?? fallbackValue))
  } catch {
    return fallbackValue
  }
}

// 对象和 JSON 文本都转成紧凑 JSON，用于比较规则是否相同；无法解析的文本原样返回。
export function stringifyRuleJson(ruleJson = {}, defaultValue = '') {
  if (ruleJson && typeof ruleJson === 'object' && !Array.isArray(ruleJson)) {
    try {
      return JSON.stringify(ruleJson)
    } catch {
      return defaultValue
    }
  }

  const text = String(ruleJson ?? '').trim()
  if (!text) {
    return defaultValue
  }

  try {
    return JSON.stringify(JSON.parse(text))
  } catch {
    return text
  }
}

export function buildRuleEditorText(rule = null) {
  const ruleJson =
    rule?.ruleJson && typeof rule.ruleJson === 'object' && !Array.isArray(rule.ruleJson)
      ? rule.ruleJson
      : createDefaultInstallConfigRuleJson()
  return JSON.stringify(ruleJson, null, 2)
}

function getJsonLineColumnByPosition(sourceText = '', position = 0) {
  const safeText = String(sourceText || '')
  const safePosition = Math.max(0, Math.min(Number(position || 0), safeText.length))
  const beforeText = safeText.slice(0, safePosition)
  const lines = beforeText.split(/\r?\n/)
  const currentLine = lines[lines.length - 1] || ''

  return {
    lineNumber: lines.length,
    columnNumber: currentLine.length + 1
  }
}

// JSON 解析失败时给出行列位置和按当前语言翻译的原因。
export function buildJsonValidationMessage(error, sourceText = '') {
  const rawMessage = String(error?.message || 'JSON 解析失败')
  const reasonText = uiText(resolveJsonErrorMessageKey(rawMessage))
  const lineColumnMatch = rawMessage.match(/line\s+(\d+)\s+column\s+(\d+)/i)
  const positionMatch = rawMessage.match(/position\s+(\d+)/i)
  let lineNumber = Number(lineColumnMatch?.[1] || 0) || 0
  let columnNumber = Number(lineColumnMatch?.[2] || 0) || 0

  if ((!lineNumber || !columnNumber) && positionMatch) {
    const position = getJsonLineColumnByPosition(sourceText, Number(positionMatch[1] || 0))
    lineNumber = position.lineNumber
    columnNumber = position.columnNumber
  }

  const positionText =
    lineNumber && columnNumber
      ? uiText('ui.lineValueColumnValue', { value1: lineNumber, value2: columnNumber })
      : ''
  return uiText('ui.invalidJSONValueValue', { value1: positionText, value2: reasonText })
}

export function validateRuleEditorText(text = '') {
  const rawText = String(text || '').trim()
  if (!rawText) {
    return {
      valid: false,
      message: uiText('ui.configurationCannotBeEmpty')
    }
  }

  let parsed = null
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return {
      valid: false,
      message: buildJsonValidationMessage(error, rawText)
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      valid: false,
      message: uiText('ui.theRuleRootMustBeAJSONObject')
    }
  }

  const validation = validateInstallConfigRuleObject(parsed)
  if (!validation.valid) {
    return {
      valid: false,
      message: validation.message || uiText('ui.ruleValidationFailed')
    }
  }

  return {
    valid: true,
    parsed: validation.parsed || parsed,
    formattedText: validation.formattedText
  }
}

// 任一标识字段非空才算有效快照。
export function normalizeProfileSnapshot(snapshot = null) {
  if (!snapshot || typeof snapshot !== 'object') {
    return null
  }

  const id = Number(snapshot?.id || 0) || null
  const profileKey = String(snapshot?.profileKey || '').trim()
  const configName = String(snapshot?.configName || '').trim()
  const configScope = String(snapshot?.configScope || '').trim()
  const sourceType = String(snapshot?.sourceType || '').trim()
  if (!id && !profileKey && !configName && !configScope && !sourceType) {
    return null
  }

  return {
    id,
    profileKey,
    configName,
    configNameKey: String(snapshot.configNameKey || ''),
    configScope,
    ownerDisplayName: String(snapshot?.ownerDisplayName || '').trim(),
    ruleVersion: toSafeNumber(snapshot?.ruleVersion, 0),
    sourceType
  }
}

/**
 * 当前方案快照的本地存储，键为 `active-install-config-profile:<来源>:<游戏键>`。
 * 读不到时回退到旧前缀 legacyPrefix 下的同名键（只读，不迁移）。
 * resolveGameKey(context, sourcePlatform) 由来源决定游戏键的取法。
 */
export function createProfileSnapshotStorage({
  sourcePlatform,
  legacyPrefix = '',
  resolveGameKey
}) {
  function resolveStorageKey(context = {}) {
    const source = context && typeof context === 'object' ? context : {}
    const platform = String(source?.sourcePlatform || sourcePlatform).trim() || sourcePlatform
    const gameKey = resolveGameKey(source, platform)
    return gameKey ? `${ACTIVE_INSTALL_CONFIG_PROFILE_STORAGE_PREFIX}:${platform}:${gameKey}` : ''
  }

  function load(context = {}) {
    const storageKey = resolveStorageKey(context)
    if (!storageKey) {
      return null
    }
    const legacyKey = legacyPrefix
      ? storageKey.replace(ACTIVE_INSTALL_CONFIG_PROFILE_STORAGE_PREFIX, legacyPrefix)
      : ''
    return (
      normalizeProfileSnapshot(storage.local.get(storageKey)) ||
      (legacyKey ? normalizeProfileSnapshot(storage.local.get(legacyKey)) : null)
    )
  }

  function persist(snapshot = null, context = {}) {
    const storageKey = resolveStorageKey(context)
    const normalizedSnapshot = normalizeProfileSnapshot(snapshot)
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

  return { resolveStorageKey, load, persist }
}
