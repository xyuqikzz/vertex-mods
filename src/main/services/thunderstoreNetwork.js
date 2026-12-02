import fs from 'node:fs/promises'
import { parseThunderstorePackageFullName } from '../../shared/sources/thunderstore-identifiers.js'
import { isRetryableRequestError, runWithRetry } from '../../shared/sources/network-retry.js'
import { requestSystemDownload, requestWithSystemNetwork } from '../security/systemNetwork.js'
import { nativeText } from './uiLanguage.js'

export const THUNDERSTORE_ORIGIN = 'https://thunderstore.io'
const PACKAGE_CDN_ORIGINS = new Set(['https://ccdn.thunderstore.io', 'https://gcdn.thunderstore.io'])
const CACHE_MS = 10 * 60 * 1000
const listings = new Map()
const REDIRECTS = new Set([301, 302, 303, 307, 308])

function errorWithCode(code, messageKey, params = {}) {
  return Object.assign(new Error(nativeText(messageKey, params)), { code, messageKey, params, status: params.status || 0 })
}

export function assertThunderstoreDownloadUrl(value) {
  try {
    const url = new URL(value)
    if (!url.username && !url.password && !url.hash && (
      (url.origin === THUNDERSTORE_ORIGIN && url.pathname.startsWith('/package/download/')) ||
      (PACKAGE_CDN_ORIGINS.has(url.origin) && /\/repository\/packages\/[^/]+\.zip$/i.test(url.pathname))
    )) return url.href
  } catch {
    // 无法解析的地址按无效下载地址处理。
  }
  throw errorWithCode('thunderstore_download_url_invalid', 'thunderstoreDownloadUrlInvalid')
}

export async function fetchThunderstoreJson(endpoint, { maxBytes = 2 * 1024 * 1024 } = {}) {
  const url = new URL(endpoint, THUNDERSTORE_ORIGIN)
  if (url.origin !== THUNDERSTORE_ORIGIN || url.username || url.password || url.hash) {
    throw errorWithCode('thunderstore_metadata_invalid', 'thunderstoreMetadataUrlInvalid')
  }
  return runWithRetry(async () => {
    const { status, data } = await requestWithSystemNetwork({
      url: url.href, method: 'GET', headers: { Accept: 'application/json' },
      timeout: 20000, responseType: 'json', maxContentLength: maxBytes
    })
    if (status === 404 || status === 410) return null
    if (status === 200 && data && typeof data === 'object') return data
    throw errorWithCode('thunderstore_metadata_failed', 'thunderstoreMetadataHttpError', { status })
  }, { retries: 2, baseDelayMs: 700, shouldRetry: isRetryableRequestError })
}

async function readDependencies(detail, versionPath) {
  let dependencies = Array.isArray(detail.dependencies) ? detail.dependencies : []
  if (Number(detail.dependency_count) > dependencies.length) {
    dependencies = []
    const endpoint = `/api/cyberstorm/package/${versionPath}/dependencies/`
    const seen = new Set()
    let next = new URL(endpoint, THUNDERSTORE_ORIGIN)
    while (next && next.origin === THUNDERSTORE_ORIGIN && next.pathname === endpoint && !seen.has(next.href)) {
      seen.add(next.href)
      const page = await fetchThunderstoreJson(next.href)
      if (!Array.isArray(page?.results)) break
      dependencies.push(...page.results)
      if (dependencies.length >= Number(detail.dependency_count) || seen.size >= 100) break
      next = page.next ? new URL(page.next, THUNDERSTORE_ORIGIN) : null
    }
  }
  const ids = dependencies.filter(dep => dep?.namespace && dep?.name && dep?.version_number)
    .map(dep => `${dep.namespace}-${dep.name}-${dep.version_number}`)
  if (ids.length < Number(detail.dependency_count)) throw errorWithCode('thunderstore_dependencies_incomplete', 'thunderstoreDependenciesIncomplete')
  return ids
}

async function fetchListing(community, namespace, name, version) {
  const packagePath = [namespace, name].map(encodeURIComponent).join('/')
  const listingPath = `/api/cyberstorm/listing/${encodeURIComponent(community)}/${packagePath}/`
  const detail = await fetchThunderstoreJson(version ? `${listingPath}v/${encodeURIComponent(version)}/` : listingPath)
  if (!detail) return null

  const fullName = `${detail.namespace}-${detail.name}`
  // 指定旧版本时，latest_version_number 仍指项目最新版本，用 full_version_name 核对当前 ZIP。
  const expectedVersion = version || String(detail.latest_version_number || '')
  if (!expectedVersion || fullName.toLowerCase() !== `${namespace}-${name}`.toLowerCase() ||
      detail.full_version_name?.toLowerCase() !== `${fullName}-${expectedVersion}`.toLowerCase()) {
    throw errorWithCode('thunderstore_version_invalid', 'thunderstoreVersionMismatch')
  }
  const versionPath = `${packagePath}/v/${encodeURIComponent(expectedVersion)}`
  const downloadPath = `/package/download/${packagePath}/${encodeURIComponent(expectedVersion)}/`
  return {
    full_name: fullName,
    name: detail.name,
    owner: detail.namespace,
    package_url: `${THUNDERSTORE_ORIGIN}/c/${encodeURIComponent(community)}/p/${packagePath}/`,
    versionInfo: {
      version_number: expectedVersion,
      download_url: assertThunderstoreDownloadUrl(detail.download_url || `${THUNDERSTORE_ORIGIN}${downloadPath}`),
      file_size: Number(detail.size) || 0,
      icon: String(detail.icon_url || ''),
      description: String(detail.description || ''),
      dependencies: await readDependencies(detail, versionPath)
    }
  }
}

export function getThunderstoreListing(community, fullName, version = '', { refreshLatest = false } = {}) {
  const { namespace, packageName } = parseThunderstorePackageFullName(fullName)
  if (!namespace || !packageName) return Promise.resolve(null)
  const key = `${community}/${namespace}/${packageName}/${version}`.toLowerCase()
  const cached = listings.get(key)
  if (cached && cached.expiresAt > Date.now() && (version || !refreshLatest || cached.expiresAt === Infinity)) return cached.result
  if (listings.size >= 2000) listings.delete(listings.keys().next().value)
  const entry = { expiresAt: Infinity }
  entry.result = fetchListing(community, namespace, packageName, version).then(result => {
    entry.expiresAt = Date.now() + (result ? CACHE_MS : 15000)
    return result
  }).catch(error => {
    if (listings.get(key) === entry) listings.delete(key)
    if (error.code?.startsWith('thunderstore_')) throw error
    throw Object.assign(errorWithCode('thunderstore_metadata_failed',
      'thunderstoreMetadataNetworkError', { name: fullName, code: error.code || 'NETWORK' }), { cause: error })
  })
  listings.set(key, entry)
  return entry.result
}

export async function openThunderstoreDownload(url, signal) {
  for (let redirect = 0; redirect <= 5; redirect++) {
    const target = assertThunderstoreDownloadUrl(url)
    const response = await requestSystemDownload(target, { signal })
    if (REDIRECTS.has(response.status) && response.headers.get('location')) {
      await response.body?.cancel()
      url = new URL(response.headers.get('location'), target).href
      continue
    }
    return response
  }
  throw errorWithCode('thunderstore_download_redirect', 'thunderstoreTooManyRedirects')
}

export async function assertThunderstoreZip(file, expectedSize = 0) {
  const handle = await fs.open(file, 'r')
  try {
    const { size } = await handle.stat()
    const header = Buffer.alloc(4)
    const tail = Buffer.alloc(Math.min(size, 65557))
    await handle.read(header, 0, 4, 0)
    await handle.read(tail, 0, tail.length, size - tail.length)
    let validFooter = false
    for (let offset = tail.length - 22; offset >= 0; offset--) {
      if (tail.readUInt32LE(offset) === 0x06054b50 && offset + 22 + tail.readUInt16LE(offset + 20) === tail.length) {
        validFooter = true
        break
      }
    }
    if ((expectedSize > 0 && size !== expectedSize) ||
        ![0x04034b50, 0x06054b50].includes(header.readUInt32LE(0)) ||
        !validFooter) {
      throw errorWithCode('thunderstore_zip_invalid', 'thunderstoreZipInvalid')
    }
  } finally {
    await handle.close()
  }
}
