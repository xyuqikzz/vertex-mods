export const WORKSHOP_COMPONENT_REQUIRED = 'workshop_component_required'

export const workshopComponentMessages = {
  'zh-CN': {
    title: 'Steam 创意工坊插件',
    description: '下载插件（{size} MB）后即可获取需要 Steam 下载工具的模组，也可以扫码登录 Steam。浏览、搜索和查看详情可直接使用。',
    download: '下载插件',
    later: '稍后',
    import: '导入 ZIP',
    openRelease: '打开发布页',
    cancel: '取消准备',
    retry: '重试下载',
    resolveTask: '准备插件并继续',
    taskWaiting: '需要 Steam 插件',
    taskSaved: '任务已保留，可在任务中心准备 Steam 插件后继续。',
    pick: '选择从 Vertex 发布页下载的 Steam 插件',
    archive: 'Steam 插件 ZIP',
    phases: {
      checking: '正在检查插件',
      downloading: '正在下载插件',
      verifying: '正在校验插件',
      extracting: '正在安装插件'
    },
    errors: {
      [WORKSHOP_COMPONENT_REQUIRED]: '请先准备 Steam 创意工坊插件。',
      component_platform_unsupported: 'Steam 创意工坊插件支持 Windows x64。',
      component_release_missing: '此版本的发布页暂无 Steam 插件。',
      component_release_invalid: '发布页的插件与此版本不匹配，请使用对应版本的附件。',
      component_network: '无法连接 GitHub，请检查网络或导入已下载的 ZIP。',
      component_timeout: '插件下载超时，请重试或导入已下载的 ZIP。',
      component_archive_invalid: '所选 ZIP 与此版本的 Steam 插件不匹配。',
      component_checksum: '插件校验失败，请重新下载对应版本的 ZIP。',
      component_download_failed: '插件下载失败，请重试或从发布页下载。',
      component_cancelled: '已取消插件准备。',
      component_busy: '插件正在准备，请稍候。',
      component_failed: '无法准备 Steam 插件，请检查存储空间和目录权限后重试。'
    }
  },
  'en-US': {
    title: 'Steam Workshop plug-in',
    description: 'Download the plug-in ({size} MB) to get mods that require the Steam download tool or sign in with a Steam QR code. You can browse, search, and view details right away.',
    download: 'Download plug-in',
    later: 'Later',
    import: 'Import ZIP',
    openRelease: 'Open release page',
    cancel: 'Cancel setup',
    retry: 'Retry download',
    resolveTask: 'Set up plug-in and continue',
    taskWaiting: 'Steam plug-in required',
    taskSaved: 'Task saved. Set up the Steam plug-in in Task Center to continue.',
    pick: 'Select the Steam plug-in downloaded from Vertex Releases',
    archive: 'Steam plug-in ZIP',
    phases: {
      checking: 'Checking plug-in',
      downloading: 'Downloading plug-in',
      verifying: 'Verifying plug-in',
      extracting: 'Installing plug-in'
    },
    errors: {
      [WORKSHOP_COMPONENT_REQUIRED]: 'Set up the Steam Workshop plug-in to continue.',
      component_platform_unsupported: 'The Steam Workshop plug-in supports Windows x64.',
      component_release_missing: 'The Steam plug-in is unavailable for this release.',
      component_release_invalid: 'The release asset does not match this version. Use the ZIP for this version.',
      component_network: 'Could not reach GitHub. Check your connection or import a downloaded ZIP.',
      component_timeout: 'The download timed out. Retry or import a downloaded ZIP.',
      component_archive_invalid: 'The selected ZIP does not match the Steam plug-in for this version.',
      component_checksum: 'Plug-in verification failed. Download the ZIP for this version again.',
      component_download_failed: 'The download failed. Retry or download the ZIP from the release page.',
      component_cancelled: 'Plug-in setup canceled.',
      component_busy: 'Plug-in setup is in progress.',
      component_failed: 'Could not set up the Steam plug-in. Check available space and folder permissions, then retry.'
    }
  }
}

export function workshopComponentErrorCode(error) {
  return Object.hasOwn(workshopComponentMessages['en-US'].errors, error?.code)
    ? error.code
    : 'component_failed'
}
