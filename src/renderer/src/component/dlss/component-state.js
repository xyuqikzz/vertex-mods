import { readonly, ref, shallowRef } from 'vue'
import { dlssApi } from './api.js'
import { dlssComponentErrorCode } from '../../../../shared/i18n/dlss-component-messages.js'

const status = shallowRef(null)
const pending = ref('')
const errorCode = ref('')
let requestId = 0
let pollTimer = null

function syncPolling() {
  if (pending.value || status.value?.progress) {
    pollTimer ||= setInterval(refreshStatus, 400)
  } else if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

async function refreshStatus() {
  const id = ++requestId
  try {
    const result = await dlssApi('component', { action: 'status' })
    if (id === requestId) {
      if (!status.value && !pending.value) errorCode.value = ''
      status.value = result
    }
  } catch (error) {
    if (id === requestId) {
      status.value = null
      errorCode.value = dlssComponentErrorCode(error)
    }
  } finally {
    syncPolling()
  }
}

async function run(action) {
  if (pending.value || status.value?.progress) return
  pending.value = action
  errorCode.value = ''
  syncPolling()
  try {
    await dlssApi('component', { action })
  } catch (error) {
    errorCode.value = dlssComponentErrorCode(error)
  } finally {
    pending.value = ''
    await refreshStatus()
  }
}

async function auxiliary(action) {
  try {
    await dlssApi('component', { action })
  } catch (error) {
    errorCode.value = dlssComponentErrorCode(error)
  }
}

export const dlssComponent = {
  status: readonly(status),
  pending: readonly(pending),
  errorCode: readonly(errorCode),
  refreshStatus,
  run,
  cancel: () => auxiliary('cancel'),
  openRelease: () => auxiliary('openRelease')
}
