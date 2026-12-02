import { selectRegisteredSourceProfile } from '@renderer/utils/source-profile-registry.js'

export function handleProfileRegistryRequest({ source, identifiers, change, expiresAt }) {
  if (Date.now() > expiresAt) return { success: false, errorCode: 'profile_unavailable' }
  const result = selectRegisteredSourceProfile(source, identifiers, change)
  if (change && result.success)
    window.dispatchEvent(
      new CustomEvent('vertex:mcp-profile-changed', {
        detail: { source, identifiers, selected: change.selected }
      })
    )
  return result
}
