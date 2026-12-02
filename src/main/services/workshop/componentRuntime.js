import path from 'node:path'
import { app } from 'electron'
import userPath from '../../initPath.js'
import { requestSystemDownload, requestWithSystemNetwork } from '../../security/systemNetwork.js'
import { fetchGithubComponentRelease } from '../component-release-asset.js'
import { nativeText } from '../uiLanguage.js'
import { createWorkshopComponent } from './component.js'
import { WORKSHOP_COMPONENT_REQUIRED, workshopComponentErrorCode } from '../../../shared/i18n/workshop-component-messages.js'

let component

export function getWorkshopComponent() {
  if (!component) {
    component = createWorkshopComponent({
      root: path.join(userPath, 'tools'),
      appVersion: app.getVersion(),
      supported: process.platform === 'win32' && process.arch === 'x64',
      fetcher: requestSystemDownload,
      getRelease: (url, signal) => fetchGithubComponentRelease(url, signal, requestWithSystemNetwork)
    })
    app.once('before-quit', component.cancel)
  }
  return component
}

export async function getWorkshopComponentBlocker() {
  const { supported, ready } = await getWorkshopComponent().status()
  if (!supported) return 'component_platform_unsupported'
  return ready ? '' : WORKSHOP_COMPONENT_REQUIRED
}

export async function requireWorkshopExecutable() {
  try {
    return await getWorkshopComponent().requireExecutable()
  } catch (error) {
    const code = workshopComponentErrorCode(error)
    throw Object.assign(new Error(nativeText(`workshopComponent.errors.${code}`)), { code, stage: code })
  }
}
