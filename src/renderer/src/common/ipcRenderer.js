import { cloneIpcPayload } from '../utils/ipc-payload.js'

function dispatch(property, channel, args) {
  const methods = window.api?.capabilities?.[property === 'invoke' ? 'commands' : 'notifications']
  if (!methods?.[channel]) throw new Error('ipc_channel_disabled')
  return methods[channel](...args)
}

export function invokeSafe(channel, payload = {}, fallback = {}) {
  let value
  try {
    value = cloneIpcPayload(payload)
    if (value === undefined) value = cloneIpcPayload(fallback)
  } catch (error) {
    console.error('IPC 参数序列化失败', error)
    value = cloneIpcPayload(fallback)
  }
  return dispatch('invoke', channel, [value])
}

/** @type {import('@shared/ipc/contracts/install-writes.js').InstallWriteInvoke} */
export const invokeInstallWrite = invokeSafe

function getIpcRenderer() {
  const ipcRenderer = globalThis.window?.electron?.ipcRenderer
  if (!ipcRenderer) {
    throw new Error('Electron ipcRenderer bridge unavailable')
  }
  return ipcRenderer
}

const ipcRenderer = new Proxy(
  {},
  {
    get(_target, property) {
      if (property === 'invoke' || property === 'send') return (channel, ...args) => {
        return dispatch(property, channel, args.map(cloneIpcPayload))
      }
      const target = getIpcRenderer()
      const value = target[property]
      return typeof value === 'function' ? value.bind(target) : value
    },
    set(_target, property, value) {
      const target = getIpcRenderer()
      target[property] = value
      return true
    },
    has(_target, property) {
      return property in getIpcRenderer()
    }
  }
)

export default ipcRenderer
