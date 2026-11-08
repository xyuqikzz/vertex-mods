import { ref } from 'vue'
import { clientI18n } from '../i18n/index.js'
import { uiMessage } from '../i18n/message.js'
import { buildCsmPayload, signCsmPayload } from '../utils/cross-source-modpack-schema.js'

const t = (key, params) => clientI18n.i18n.global.t(key, params)

export function useModSourceProfileFiles({
  prepareExport,
  emptyMessage,
  pickImport,
  openImport,
  openExport,
  message,
  exportLoading = ref(false)
}) {
  const importLoading = ref(false)
  async function handleExportToFile() {
    if (exportLoading.value) return
    exportLoading.value = true
    try {
      const { manifest, options } = await prepareExport()
      if (!manifest.items?.length) {
        message.warning(emptyMessage())
        return
      }
      const csm = buildCsmPayload(manifest)
      csm.checksum = await signCsmPayload(csm)
      openExport({ ...options, profilePayload: csm })
    } catch (error) {
      message.error(
        uiMessage('ui.exportFailedValue', { value1: error?.message || t('tools.unknownError') })
      )
    } finally {
      exportLoading.value = false
    }
  }
  async function handleImportFromFile() {
    if (importLoading.value) return
    importLoading.value = true
    try {
      const result = await pickImport()
      if (result?.canceled) return
      if (!result?.success) {
        message.error(result?.message || t('ui.importFailed'))
        return
      }
      if (result.kind !== 'offline-pack') {
        message.error(uiMessage('ui.chooseAV2OfflinePackageVxpack'))
        return
      }
      openImport(result.packagePath || result.filePath)
    } catch (error) {
      message.error(
        uiMessage('ui.importFailedValue', { value1: error?.message || t('tools.unknownError') })
      )
    } finally {
      importLoading.value = false
    }
  }
  return { handleExportToFile, handleImportFromFile }
}
