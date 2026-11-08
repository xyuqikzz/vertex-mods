import { invokeSafe as invokeIpc } from '@renderer/common/ipcRenderer.js'

export function analyzeLocalModSources(payload = {}) {
  return invokeIpc('localModImport:analyze', payload)
}

export function listLocalModLibrary(payload = {}) {
  return invokeIpc('localModImport:listLibrary', payload)
}
