import { onScopeDispose, ref } from 'vue'
import ipcRenderer from '../common/ipcRenderer.js'
import { clientI18n } from '../i18n/index.js'
import { uiMessage } from '../i18n/message.js'

const t = (key, params) => clientI18n.i18n.global.t(key, params)

export function useModSourceProfileActions({
  profileState,
  resolveTarget,
  refreshInstalled,
  message,
  confirm,
  profileSwitching,
  profileSwitchProgress,
  createProfileModal
}) {
  const mutating = ref(false)
  let disposed = false
  let closeTimer
  let progressListener
  const busy = () => disposed || mutating.value || profileSwitching.value
  const isActive = (name) =>
    String(name || '').toLowerCase() ===
    String(profileState.activeProfileName.value || '').toLowerCase()
  const target = () => ({ ...resolveTarget(), endpointType: 0 })
  const failure = (key, error) =>
    message.error(
      uiMessage(key, {
        value1: error?.message || t('tools.unknownError')
      })
    )

  function openCreateProfileModal() {
    if (busy()) return
    createProfileModal.value = { open: true, confirmLoading: false, name: '' }
  }

  async function confirmCreateProfileModal() {
    if (busy() || createProfileModal.value.confirmLoading) return
    const validation = profileState.validateNewProfileName(createProfileModal.value.name)
    if (!validation.ok) return message.warning(validation.reason)
    createProfileModal.value.confirmLoading = true
    try {
      profileState.ensureProfile(validation.name, { select: false })
      message.success(uiMessage('ui.profileCreatedValue', { value1: validation.name }))
      createProfileModal.value = { open: false, confirmLoading: false, name: '' }
    } catch (error) {
      createProfileModal.value.confirmLoading = false
      failure('ui.couldNotCreateProfileValue', error)
    }
  }

  async function handleProfileRename(payload = {}) {
    if (busy()) return
    const currentName = profileState.resolveProfileNameInList(payload?.profileName)
    const validation = profileState.validateProfileRename(currentName, payload?.name)
    if (!validation.ok) return message.warning(validation.reason)
    mutating.value = true
    try {
      const result = await ipcRenderer.invoke('sourceProfile:rename', {
        ...target(),
        previousProfile: currentName,
        nextProfile: validation.name
      })
      if (!result?.success) throw new Error(result?.message || t('ui.couldNotRenameProfile'))
      profileState.renameProfile(currentName, validation.name)
      await refreshInstalled?.('rename')
      message.success(result.message || t('ui.renamedToValue', { value1: validation.name }))
    } catch (error) {
      failure('ui.couldNotRenameValue', error)
    } finally {
      mutating.value = false
    }
  }

  async function handleProfileSwitch(name) {
    if (busy()) return
    clearTimeout(closeTimer)
    profileSwitching.value = true
    profileSwitchProgress.value = {
      open: true,
      stage: 'start',
      targetProfile: name,
      fromProfile: profileState.activeProfileName.value,
      current: 0,
      total: 0,
      modName: '',
      disabledCount: 0,
      enabledCount: 0
    }
    const onProgress = (_event, data = {}) => {
      if (disposed) return
      if (data.stage === 'start') {
        profileSwitchProgress.value.total = data.totalSteps || 0
      } else if (data.stage === 'disabling' || data.stage === 'enabling') {
        Object.assign(profileSwitchProgress.value, {
          stage: data.stage,
          current: data.current || 0,
          total: data.total || 0,
          modName: data.modName || ''
        })
      } else if (data.stage === 'done') {
        Object.assign(profileSwitchProgress.value, {
          stage: 'done',
          disabledCount: data.disabledCount || 0,
          enabledCount: data.enabledCount || 0
        })
      }
    }
    progressListener = onProgress
    ipcRenderer.on('sourceProfile:switchProgress', onProgress)
    try {
      const result = await ipcRenderer.invoke('sourceProfile:switch', {
        ...target(),
        targetProfile: name,
        currentProfile: profileState.activeProfileName.value
      })
      if (!result?.success) {
        if (result?.needRecovery && !disposed) await refreshInstalled?.('switch')
        throw new Error(result?.message || t('ui.someOperationsFailedWhileSwitchingProfiles'))
      }
      profileState.setSelectedProfile(name)
      if (!disposed) await refreshInstalled?.('switch')
      message.success(
        result.message ||
          t('ui.switchedToProfileValue', { value1: profileState.activeProfileName.value })
      )
    } catch (error) {
      failure('ui.couldNotSwitchValue', error)
    } finally {
      ipcRenderer.removeListener('sourceProfile:switchProgress', onProgress)
      progressListener = undefined
      profileSwitching.value = false
      if (!disposed)
        closeTimer = setTimeout(() => {
          profileSwitchProgress.value.open = false
        }, 600)
    }
  }

  function handleProfileDelete(name) {
    if (busy()) return
    const resolvedName = profileState.resolveProfileNameInList(name)
    if (resolvedName === profileState.defaultProfileName.value) return
    if (isActive(resolvedName))
      return message.warning(uiMessage('ui.theCurrentProfileIsInUseAndCannotBeDeleted'))
    confirm({
      get title() {
        return t('ui.deleteThisProfile')
      },
      get content() {
        return t('ui.deletingProfileValueDisablesAndUninstallsAllItsModsAnd', {
          value1: resolvedName
        })
      },
      get okText() {
        return t('ui.deleteProfile')
      },
      get cancelText() {
        return t('ui.cancel')
      },
      okButtonProps: { danger: true },
      async onOk() {
        if (busy()) return
        const targetName = profileState.resolveProfileNameInList(name)
        if (targetName === profileState.defaultProfileName.value || isActive(targetName)) {
          message.warning(uiMessage('ui.theCurrentProfileIsInUseAndCannotBeDeleted'))
          return
        }
        mutating.value = true
        try {
          const result = await ipcRenderer.invoke('sourceProfile:delete', {
            ...target(),
            targetProfile: targetName,
            isDefault: false
          })
          if (!result?.success) throw new Error(result?.message || t('ui.couldNotDeleteProfile'))
          profileState.removeProfile(targetName)
          await refreshInstalled?.('delete')
          message.success(result.message || t('ui.profileDeletedValue', { value1: resolvedName }))
        } finally {
          mutating.value = false
        }
      }
    })
  }

  onScopeDispose(() => {
    disposed = true
    clearTimeout(closeTimer)
    if (progressListener)
      ipcRenderer.removeListener('sourceProfile:switchProgress', progressListener)
  })
  return {
    openCreateProfileModal,
    confirmCreateProfileModal,
    handleProfileRename,
    handleProfileSwitch,
    handleProfileDelete
  }
}
