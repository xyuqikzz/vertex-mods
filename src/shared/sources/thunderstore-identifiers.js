import { toTrimmedString as toSafeText } from '../utils/values.js'

// 来源接口与旧展示层对缺失作者、作者空白的处理不同，显式保留。
export function parseThunderstorePackageFullName(
  fullName = '',
  { strictNamespace = true, fallbackToInput = true } = {}
) {
  const raw = toSafeText(fullName)
  if (!raw) {
    return {
      namespace: '',
      packageName: '',
      fullName: ''
    }
  }

  const matched = raw.match(strictNamespace ? /^([^-\s]+)-(.+)$/ : /^([^-]+)-(.+)$/)
  if (!matched) {
    return {
      namespace: '',
      packageName: fallbackToInput ? raw : '',
      fullName: raw
    }
  }

  return {
    namespace: toSafeText(matched[1]),
    packageName: toSafeText(matched[2]),
    fullName: raw
  }
}

export function parseThunderstoreDependency(depString = '', { trimName = true } = {}) {
  const raw = toSafeText(depString)
  if (!raw) {
    return {
      fullName: '',
      requiredVersion: ''
    }
  }

  const match = raw.match(/^(.+)-(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/)
  if (match) {
    return {
      fullName: trimName ? toSafeText(match[1]) : match[1],
      requiredVersion: toSafeText(match[2])
    }
  }

  return {
    fullName: raw,
    requiredVersion: ''
  }
}

// 社区标识：完整 URL 取 /c/<社区> 或第一段路径，也接受 "/c/xxx"、"c/xxx" 和裸名称；统一小写。
export function normalizeCommunityIdentifier(community = '') {
  const raw = toSafeText(community)
  if (!raw) return ''

  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw)
      const parts = url.pathname.split('/').filter(Boolean)
      const cIndex = parts.findIndex((part) => part.toLowerCase() === 'c')
      if (cIndex >= 0 && parts[cIndex + 1]) {
        return decodeURIComponent(parts[cIndex + 1])
          .trim()
          .toLowerCase()
      }
      return decodeURIComponent(parts[0] || '')
        .trim()
        .toLowerCase()
    } catch {
      return ''
    }
  }

  const segments = raw
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean)
  if (segments.length >= 2 && segments[0].toLowerCase() === 'c') {
    return decodeURIComponent(segments[1]).trim().toLowerCase()
  }
  return decodeURIComponent(segments[segments.length - 1] || '')
    .trim()
    .toLowerCase()
}
