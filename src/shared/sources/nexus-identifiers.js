import { toTrimmedString as toSafeText, toSafeNumber } from '../utils/values.js'

function normalizeGameDomainName(value = '') {
  return toSafeText(value).replace(/^\/+|\/+$/g, '')
}

// 保留调用方对域名大小写及数字溢出的兼容策略。
export function parseNexusModPageLink(
  value = '',
  { normalizeDomain = normalizeGameDomainName, parseModId = toSafeNumber } = {}
) {
  const rawUrl = toSafeText(value)
  if (!rawUrl) {
    return {
      isNexusModLink: false,
      domainName: '',
      modId: 0,
      fileId: 0
    }
  }

  try {
    const url = new URL(rawUrl)
    const hostname = toSafeText(url.hostname).toLowerCase()
    const isNexusHost =
      hostname === 'nexusmods.com' ||
      hostname === 'www.nexusmods.com' ||
      hostname === 'next.nexusmods.com'
    const pathMatch = url.pathname.match(/^\/([^/]+)\/mods\/(\d+)(?:\/|$)/i)

    if (!isNexusHost || !pathMatch) {
      return {
        isNexusModLink: false,
        domainName: '',
        modId: 0,
        fileId: 0
      }
    }

    const fileId = toSafeNumber(
      url.searchParams.get('file_id') || url.searchParams.get('fileId'),
      0
    )

    return {
      isNexusModLink: true,
      domainName: normalizeDomain(pathMatch[1]),
      modId: parseModId(pathMatch[2], 0),
      fileId: fileId > 0 ? fileId : 0
    }
  } catch {
    return {
      isNexusModLink: false,
      domainName: '',
      modId: 0,
      fileId: 0
    }
  }
}
