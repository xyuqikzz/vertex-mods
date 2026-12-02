import { APP_REPOSITORY_URL, GITHUB_UPDATE_PROVIDER, getAppReleaseUrl, parseAppVersion } from '../../shared/app/app-release.js'
import { fail } from './dlss/files.js'

export function resolveGithubComponentRelease(appVersion, name) {
  const parsed = parseAppVersion(appVersion)
  const tag = parsed ? `v${parsed.version}` : ''
  const { owner, repo } = GITHUB_UPDATE_PROVIDER
  return {
    tag,
    name,
    page: getAppReleaseUrl(tag),
    api: `https://api.github.com/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`,
    asset: `${APP_REPOSITORY_URL}/releases/download/${encodeURIComponent(tag)}/${name}`
  }
}

export function readGithubComponentAsset(response, release, maxSize) {
  const assets = Array.isArray(response?.assets) ? response.assets.filter(item => item?.name === release.name) : []
  const [asset] = assets
  if (response?.tag_name !== release.tag || response.draft || assets.length !== 1 ||
      asset.state !== 'uploaded' || asset.browser_download_url !== release.asset) fail('component_release_missing')
  if (!Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > maxSize ||
      !/^sha256:[a-f0-9]{64}$/i.test(asset.digest || '')) fail('component_release_invalid')
  return { url: release.asset, size: asset.size, sha256: asset.digest.slice(7).toLowerCase() }
}

export async function fetchGithubComponentRelease(url, signal, request) {
  let response
  try {
    response = await request({
      url, method: 'GET', headers: { Accept: 'application/vnd.github+json' }, signal,
      timeout: 20000, responseType: 'json', maxContentLength: 1024 * 1024
    })
  } catch (error) {
    throw Object.assign(new Error('GitHub release request failed'), { code: 'component_network', cause: error })
  }
  if (response.status === 404) return null
  if (response.status !== 200) fail('component_download_failed')
  return response.data
}
