import { readonly, ref, shallowRef } from 'vue'
import ipcRenderer from '@renderer/common/ipcRenderer.js'
import { WORKSHOP_COMPONENT_REQUIRED, workshopComponentErrorCode } from '../../../shared/i18n/workshop-component-messages.js'

const deferredKey = 'vertex.workshopComponent.deferredVersion'
const open = ref(false)
const status = shallowRef(null)
const pending = ref('')
const errorCode = ref('')
let decision
let statusRequest
let timer

async function invoke(action) {
  const result = await ipcRenderer.invoke('workshop:component', action)
  if (!result?.success) throw Object.assign(new Error(result?.message), { code: result?.code })
  return result
}

function finish(ready) {
  if (!decision) return
  const { resolve } = decision
  decision = null
  open.value = false
  clearInterval(timer)
  try {
    if (ready) localStorage.removeItem(deferredKey)
    else if (status.value?.version) localStorage.setItem(deferredKey, status.value.version)
  } catch {
    // 存储不可用时也要结束当前对话，避免阻塞原操作。
  }
  resolve(ready)
}

function refreshStatus() {
  statusRequest ||= invoke('status').then(({ data }) => {
    status.value = data
    if (data.ready && !data.progress && !pending.value) finish(true)
    return data
  }).finally(() => { statusRequest = null })
  return statusRequest
}

export async function requestWorkshopComponent({ automatic = false, isCurrent = () => true } = {}) {
  let current
  try {
    current = await refreshStatus()
  } catch (error) {
    if (automatic) return false
    throw error
  }
  if (!isCurrent()) return false
  if (current.ready) return true
  if (automatic && (!current.supported || localStorage.getItem(deferredKey) === current.version)) return false
  if (decision) return decision.promise
  decision = Promise.withResolvers()
  open.value = true
  errorCode.value = ''
  timer = setInterval(() => {
    void refreshStatus().catch(error => { errorCode.value = workshopComponentErrorCode(error) })
  }, 450)
  return decision.promise
}

async function run(action) {
  if (pending.value || status.value?.progress) return
  pending.value = action
  errorCode.value = ''
  try {
    const result = await invoke(action)
    if (result.data?.ready) finish(true)
  } catch (error) {
    errorCode.value = workshopComponentErrorCode(error)
  } finally {
    pending.value = ''
    await refreshStatus().catch(() => {})
  }
}

async function auxiliary(action) {
  try {
    await invoke(action)
  } catch (error) {
    errorCode.value = workshopComponentErrorCode(error)
  }
}

// 预检已保存原任务，准备好插件后沿用同一 jobId 继续。
export async function continueWorkshopTask(result) {
  const code = result?.precheck?.blockers?.find(check => check.key?.startsWith('workshop_component:'))?.detail?.code
  if (!code) return null
  if (code !== WORKSHOP_COMPONENT_REQUIRED) throw Object.assign(new Error(), { code })
  if (!await requestWorkshopComponent()) return false
  const response = await ipcRenderer.invoke('source-install-task:retry', {
    jobId: result.jobId, expectedState: result.state
  })
  if (!response?.success) throw new Error(response?.message)
  return true
}

export const workshopComponent = {
  open: readonly(open),
  status: readonly(status),
  pending: readonly(pending),
  errorCode: readonly(errorCode),
  dismiss: () => { if (!pending.value && !status.value?.progress) finish(false) },
  run,
  cancel: () => auxiliary('cancel'),
  openRelease: () => auxiliary('openRelease')
}
