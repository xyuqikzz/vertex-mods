import {
  toSafeText,
  toSafeNumber,
  toPlainJson,
  pickFirstText
} from '../../../../shared/utils/values.js'
import { parseJsonContainer } from '../../../../shared/utils/json-values.js'
export { toSafeText, toSafeNumber, toPlainJson, pickFirstText, parseJsonContainer }
// 安装计划内部的值归一化。
import { resolveSourcePlatformLabel } from '../../../../shared/sources/source-platform-registry.js'

export function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function resolveSourceLabel(source = '') {
  return resolveSourcePlatformLabel(source, 'Vertex')
}

export function normalizeTextKey(value = '') {
  return toSafeText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
}
