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

function parseThunderstoreSemver(version = '') {
  const raw = String(version || '').trim()
  const match = raw.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[\w.-]+)?$/)
  if (!match) {
    return null
  }

  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : []
  }
}

function comparePrereleaseIdentifiers(left = '', right = '') {
  const leftText = String(left || '')
  const rightText = String(right || '')
  const leftNumeric = /^\d+$/.test(leftText)
  const rightNumeric = /^\d+$/.test(rightText)

  if (leftNumeric && rightNumeric) {
    return Number(leftText) - Number(rightText)
  }
  if (leftNumeric !== rightNumeric) {
    return leftNumeric ? -1 : 1
  }
  return leftText.localeCompare(rightText)
}

export function compareThunderstoreSemver(leftVersion = '', rightVersion = '') {
  const left = parseThunderstoreSemver(leftVersion)
  const right = parseThunderstoreSemver(rightVersion)
  if (!left || !right) {
    return null
  }

  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) {
      return left[key] - right[key]
    }
  }

  if (!left.prerelease.length && !right.prerelease.length) {
    return 0
  }
  if (!left.prerelease.length) {
    return 1
  }
  if (!right.prerelease.length) {
    return -1
  }

  const maxLength = Math.max(left.prerelease.length, right.prerelease.length)
  for (let i = 0; i < maxLength; i += 1) {
    if (left.prerelease[i] === undefined) {
      return -1
    }
    if (right.prerelease[i] === undefined) {
      return 1
    }
    const result = comparePrereleaseIdentifiers(left.prerelease[i], right.prerelease[i])
    if (result !== 0) {
      return result
    }
  }

  return 0
}
