// Thunderstore 列表页和版本安装弹窗共用：把包的依赖（字符串或对象）整理成安装确认里的依赖预览。
import {
  parseThunderstoreDependency,
  parseThunderstorePackageFullName as parsePackageFullName
} from '../../../../../shared/sources/thunderstore-identifiers.js'

export function parseThunderstorePackageFullName(fullName = '') {
  return parsePackageFullName(String(fullName || ''), {
    strictNamespace: false,
    fallbackToInput: false
  })
}

function toDependencyReference(item) {
  if (typeof item === 'string') {
    return item.trim()
  }

  if (!item || typeof item !== 'object') {
    return ''
  }

  const fullName = String(item?.full_name || item?.fullName || '').trim()
  const requiredVersion = String(item?.version_number || item?.version || '').trim()
  if (fullName && requiredVersion) {
    return `${fullName}-${requiredVersion}`
  }
  return fullName
}

// 按「包名@版本」（不区分大小写）去重。
export function buildThunderstoreDependencyPreviewItems(input = []) {
  const source = Array.isArray(input) ? input : []
  const result = []
  const seen = new Set()

  for (const item of source) {
    const { fullName, requiredVersion } = parseThunderstoreDependency(
      String(toDependencyReference(item) || '')
    )
    if (!fullName) {
      continue
    }

    const normalizedKey = `${String(fullName).trim().toLowerCase()}@${String(requiredVersion || '')
      .trim()
      .toLowerCase()}`
    if (seen.has(normalizedKey)) {
      continue
    }
    seen.add(normalizedKey)

    const parsed = parseThunderstorePackageFullName(fullName)
    result.push({
      key: normalizedKey,
      fullName,
      namespace: parsed.namespace,
      packageName: parsed.packageName || fullName,
      requiredVersion
    })
  }

  return result
}
