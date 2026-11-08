import { normalizeLaunchArgumentList } from '../../../../../shared/installation/launch-arguments.js'
export function normalizePathLike(input = '') {
  return String(input || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
}

export function toPathParts(relativePath = '') {
  const text = normalizePathLike(relativePath)
  return text ? text.split('/') : []
}

export { normalizeLaunchArgumentList }
