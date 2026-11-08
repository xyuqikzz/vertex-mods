import { toTrimmedString as toSafeText } from '../utils/values.js'

function splitVamPackage(value) {
  const base = toSafeText(value).replace(/\.var$/i, '')
  return { base, parts: base.split('.').filter(Boolean) }
}

// 安装记录使用数字版本；整合包引用必须保留 latest 和原始版本文本。
export function parseNumericVamPackage(value = '', fallbackVersion = 1, defaultVersion = 1) {
  const { base, parts } = splitVamPackage(value)
  if (parts.length < 2) {
    return {
      creator: '',
      name: base,
      version: Number(fallbackVersion || defaultVersion),
      sourceModKey: base,
      id: base
    }
  }
  const creator = parts[0]
  const last = parts[parts.length - 1]
  const hasVersion = /^\d+$/.test(last) || last.toLowerCase() === 'latest'
  const version = /^\d+$/.test(last) ? Number(last) : Number(fallbackVersion || defaultVersion)
  const name = (hasVersion ? parts.slice(1, -1) : parts.slice(1)).join('.')
  const sourceModKey = [creator, name || parts.slice(1).join('.')].filter(Boolean).join('.')
  return {
    creator,
    name: name || parts.slice(1).join('.'),
    version: version || 1,
    sourceModKey,
    id: [sourceModKey, version || 1].filter(Boolean).join('.')
  }
}

export function parseVamPackageReference(value = '', fallbackVersion = '') {
  const { base, parts } = splitVamPackage(value)
  if (parts.length < 2) {
    return {
      creator: '',
      name: base,
      version: toSafeText(fallbackVersion),
      sourceModKey: base,
      id: base
    }
  }
  const creator = parts[0]
  const last = parts.at(-1)
  const hasVersion = /^\d+$/.test(last) || last.toLowerCase() === 'latest'
  const version = hasVersion ? last : toSafeText(fallbackVersion)
  const name = (hasVersion ? parts.slice(1, -1) : parts.slice(1)).join('.')
  const sourceModKey = [creator, name || parts.slice(1).join('.')].filter(Boolean).join('.')
  return {
    creator,
    name: name || parts.slice(1).join('.'),
    version,
    sourceModKey,
    id: [sourceModKey, version].filter(Boolean).join('.')
  }
}
