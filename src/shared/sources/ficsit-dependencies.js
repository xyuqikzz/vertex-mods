import { pickFirstText, toTrimmedString } from '../utils/values.js'

// Ficsit 依赖记录：字符串直接当作 modReference；对象依次取
// modReference / mod_reference / sourceModKey / source_mod_key 中第一个非空值，取不到返回 null。
export function normalizeFicsitDependencyRecord(item = {}) {
  if (typeof item === 'string') {
    const modReference = toTrimmedString(item)
    if (!modReference) return null
    return {
      source: 'ficsit',
      sourceType: 'ficsit',
      sourceModKey: modReference,
      dependencyRole: 'ficsit_requirement',
      modReference,
      condition: '',
      optional: false,
      name: modReference,
      version: ''
    }
  }

  const source = item && typeof item === 'object' ? item : {}
  const modReference = pickFirstText(
    source.modReference,
    source.mod_reference,
    source.sourceModKey,
    source.source_mod_key
  )
  if (!modReference) {
    return null
  }

  return {
    source: 'ficsit',
    sourceType: 'ficsit',
    sourceModKey: pickFirstText(source.sourceModKey, source.source_mod_key, modReference),
    dependencyRole: toTrimmedString(source.dependencyRole || 'ficsit_requirement'),
    modReference,
    condition: toTrimmedString(source.condition || source.requiredVersion),
    optional: source.optional === true,
    name: pickFirstText(source.name, source.modName, modReference),
    version: toTrimmedString(source.version)
  }
}
