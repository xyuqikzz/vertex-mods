export const dlssComponentMessages = {
  'zh-CN': {
    checking: '正在检查 DLSS5 组件…',
    missing: '下载或导入 DLSS5 组件，激活后即可为游戏安装。',
    ready: 'DLSS5 组件 {version} 已就绪，激活后可用于游戏。',
    active: 'DLSS5 组件 {version} 已激活。',
    unsupported: 'DLSS5 组件适用于 Windows x64。',
    download: '下载组件',
    import: '导入 ZIP',
    activate: '激活组件',
    cancel: '取消',
    release: '打开 GitHub 发布页',
    pick: '选择 Vertex DLSS5 组件 ZIP',
    archive: 'DLSS5 组件包',
    checkingDownload: '正在查找 GitHub 发布附件…',
    downloading: '正在下载 DLSS5 组件…',
    downloadProgress: '正在下载 DLSS5 组件 · {percent}%',
    verifying: '正在校验组件包…',
    extracting: '正在解包并逐个校验组件文件…',
    activating: '正在激活 DLSS5 组件…',
    errors: {
      component_busy: '已有组件操作正在进行。',
      component_platform_unsupported: '当前平台无法使用 DLSS5 组件。',
      component_release_missing: '此版本的 DLSS5 组件尚未在 GitHub 发布。',
      component_release_invalid: 'GitHub 组件附件的完整性信息无效。',
      component_archive_invalid: '请选择与当前 Vertex 版本匹配的 DLSS5 组件 ZIP。',
      component_integrity: '组件文件缺失或未通过校验，请重新下载或导入。',
      component_activation_required: '请在 DLSS5 游戏工具中下载或导入组件，然后激活。',
      component_cancelled: '已取消组件操作。',
      component_download_failed: 'DLSS5 组件下载失败，请重试或从 GitHub 发布页下载后导入。',
      component_network: '无法连接 GitHub，请检查网络或导入已下载的组件。',
      component_timeout: 'DLSS5 组件下载超时，请重试。',
      component_checksum: '组件包 SHA-256 校验失败，请重新下载。',
      component_too_large: '组件包大小与发布信息不符。',
      component_source_rejected: '组件下载地址无效。',
      component_disk_full: '磁盘空间不足，无法保存 DLSS5 组件。',
      component_operation_failed: '组件操作失败，请检查文件权限或重试。'
    }
  },
  'en-US': {
    checking: 'Checking the DLSS5 component…',
    missing: 'Download or import the DLSS5 component and activate it before installing DLSS5 for a game.',
    ready: 'DLSS5 component {version} is ready. Activate it to use it with games.',
    active: 'DLSS5 component {version} is active.',
    unsupported: 'The DLSS5 component is available on Windows x64.',
    download: 'Download component',
    import: 'Import ZIP',
    activate: 'Activate component',
    cancel: 'Cancel',
    release: 'Open GitHub release',
    pick: 'Select the Vertex DLSS5 component ZIP',
    archive: 'DLSS5 component archive',
    checkingDownload: 'Looking for the GitHub release asset…',
    downloading: 'Downloading the DLSS5 component…',
    downloadProgress: 'Downloading the DLSS5 component · {percent}%',
    verifying: 'Verifying the component archive…',
    extracting: 'Extracting and verifying component files…',
    activating: 'Activating the DLSS5 component…',
    errors: {
      component_busy: 'Another component operation is in progress.',
      component_platform_unsupported: 'The DLSS5 component is unavailable on this platform.',
      component_release_missing: 'The DLSS5 component for this version is unavailable on GitHub.',
      component_release_invalid: 'The GitHub component asset has invalid integrity information.',
      component_archive_invalid: 'Select the DLSS5 component ZIP for this version of Vertex.',
      component_integrity: 'Component files are missing or failed verification. Download or import the component again.',
      component_activation_required: 'Open the DLSS5 game tool, download or import the component, then activate it.',
      component_cancelled: 'Component operation canceled.',
      component_download_failed: 'The download failed. Try again or download the component from GitHub and import it.',
      component_network: 'Could not connect to GitHub. Check your connection or import a downloaded component.',
      component_timeout: 'The DLSS5 component download timed out. Try again.',
      component_checksum: 'The component archive failed SHA-256 verification. Download it again.',
      component_too_large: 'The archive size does not match the published component.',
      component_source_rejected: 'The component download address is invalid.',
      component_disk_full: 'There is insufficient disk space to save the DLSS5 component.',
      component_operation_failed: 'The component operation failed. Check file permissions or try again.'
    }
  }
}

export function dlssComponentErrorCode(error) {
  if (error?.code === 'ENOSPC') return 'component_disk_full'
  return Object.hasOwn(dlssComponentMessages['en-US'].errors, error?.code)
    ? error.code
    : 'component_operation_failed'
}
