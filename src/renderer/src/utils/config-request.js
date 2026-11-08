import ipcRenderer from '@renderer/common/ipcRenderer.js'

export async function requestConfigByKey(key, fallback = {}) {
  try {
    const result = await ipcRenderer.invoke('getConfigByKey', { key: String(key || '') })
    return result === null || result === undefined ? fallback : result
  } catch (error) {
    console.warn(`读取配置失败：${String(key || '')}`, error)
    return fallback
  }
}

export function requestSystemConfigSettings(fallback = {}) {
  return requestConfigByKey('systemConfig.settings', fallback)
}

// 来源页的便捷入口忽略事件回调参数，始终使用普通对象作为失败回退。
export function requestSystemConfig() {
  return requestSystemConfigSettings({})
}
