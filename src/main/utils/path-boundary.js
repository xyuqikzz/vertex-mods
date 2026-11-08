import path from 'node:path'

// 这里只判断路径边界；涉及落盘或删除时，调用方仍须执行已有的真实路径检查。
export function isPathInside(parentPath, childPath, { allowEqual = false } = {}) {
  if (
    typeof parentPath !== 'string' ||
    typeof childPath !== 'string' ||
    !parentPath.trim() ||
    !childPath.trim() ||
    parentPath.includes('\0') ||
    childPath.includes('\0')
  ) {
    return false
  }

  const relative = path.relative(path.resolve(parentPath), path.resolve(childPath))
  if (!relative) return allowEqual
  // '..mods' 是合法目录名，只有完整的 '..' 路径段才表示越界。
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

// 子路径与父路径相同也算在内。
export function isPathInsideOrEqual(parentPath, childPath) {
  return isPathInside(parentPath, childPath, { allowEqual: true })
}
