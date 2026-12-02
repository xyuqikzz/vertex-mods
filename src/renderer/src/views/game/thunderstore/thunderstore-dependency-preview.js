export function buildThunderstoreDependencyPreview(modal, t) {
  const packages = (modal.installPlan || []).slice(0, -1)
  return {
    state: modal.versionDetailLoading ? 'resolving' : 'ready',
    count: packages.length,
    progressText: t('ui.resolvingDependencies'),
    emptyText: t('ui.thisVersionHasNoDependencies'),
    items: packages.map(item => {
      const declared = item.declaredVersions.join(', ')
      const download = modal.mode === 'download'
      let statusText = t('modBrowser.dependencyDownload')
      if (!download && item.reuseInstalled) statusText = t('modBrowser.dependencyReuse')
      else if (!download && item.installedVersion && item.installedVersion !== item.version) statusText = t('modBrowser.dependencyReplace')
      else if (!download && item.installedVersion === item.version) statusText = t('modBrowser.dependencyRepair')
      return {
        key: item.fullName,
        name: item.fullName,
        meta: t('modBrowser.dependencyTarget', { version: item.version }),
        note: item.installedVersion
          ? t('modBrowser.dependencyDeclaredInstalled', { declared, installed: item.installedVersion })
          : t('modBrowser.dependencyDeclared', { declared }),
        status: !download && item.reuseInstalled ? 'installed' : 'install',
        statusText
      }
    })
  }
}
