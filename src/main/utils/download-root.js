import path from 'node:path'

// 默认下载目录放在基准路径所在盘的 Vertex\dow；解析失败返回空串，回退位置由调用方决定。
export function resolveDriveDownloadRoot(basePath = '', defaultBasePath = '') {
  const safeBasePath = String(basePath || '').trim()
  try {
    const driveRoot = String(
      path.parse(path.resolve(safeBasePath || defaultBasePath)).root || ''
    ).trim()
    return driveRoot ? path.join(driveRoot, 'Vertex', 'dow') : ''
  } catch (error) {
    console.log('默认下载路径解析失败，使用回退目录', error)
    return ''
  }
}
