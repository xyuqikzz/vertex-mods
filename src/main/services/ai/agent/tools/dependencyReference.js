// AI 依赖工具共用：把来源返回的依赖（字符串或对象）整理成统一的依赖引用。
import { toSafeText, toPlainJson, pickFirstText } from '../../../../../shared/utils/values.js'

export function normalizeDependencyReference(dependency = {}, options = {}) {
  if (typeof dependency === 'string') {
    const text = toSafeText(dependency)
    if (!text) return null
    return {
      source: options.source || '',
      id: text,
      name: text,
      version: '',
      optional: false,
      installState: options.installState || 'metadata_only',
      raw: text
    }
  }

  if (!dependency || typeof dependency !== 'object') {
    return null
  }

  const id = pickFirstText(
    dependency.id,
    dependency.modId,
    dependency.mod_id,
    dependency.modReference,
    dependency.mod_reference,
    dependency.packageFullName,
    dependency.fullName,
    dependency.full_name,
    dependency.name
  )
  if (!id) return null

  return {
    source: options.source || '',
    id,
    modId: pickFirstText(dependency.modId, dependency.mod_id),
    modReference: pickFirstText(dependency.modReference, dependency.mod_reference),
    packageFullName: pickFirstText(
      dependency.packageFullName,
      dependency.fullName,
      dependency.full_name
    ),
    name: pickFirstText(dependency.name, dependency.displayName, dependency.modReference, id),
    version: pickFirstText(dependency.version, dependency.version_number, dependency.versionId),
    condition: toSafeText(dependency.condition),
    optional: dependency.optional === true,
    installState: options.installState || toSafeText(dependency.installState, 'metadata_only'),
    dependencyRole: pickFirstText(dependency.dependencyRole, dependency.dependency_role),
    raw: toPlainJson(dependency, {})
  }
}

export function normalizeDependencyList(list = [], options = {}) {
  return (Array.isArray(list) ? list : [])
    .map((item) => normalizeDependencyReference(item, options))
    .filter(Boolean)
}
