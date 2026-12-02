import { h } from 'vue'
import { confirmDialog } from '@renderer/common/confirm-dialog.js'
import SourceModpackInspectionConfirmContent from '@renderer/views/game/sourceModpack/component/SourceModpackInspectionConfirmContent.vue'
import { clientI18n } from '../i18n/index.js'

const uiText = (key) => clientI18n.i18n.global.t(key)

export function requestSourceModpackInspectionConfirmation(inspection = {}) {
  const mode = String(inspection.mode || '')
  if (mode === 'latest') return Promise.resolve(false)
  if (mode === 'conflict') {
    // 冲突时只告知原因，不提供继续安装；用统一的确认弹窗（只有「知道了」）。
    confirmDialog({
      get title() { return uiText('ui.thisModpackConflictsWithLocalMods') },
      content: h(SourceModpackInspectionConfirmContent, { inspection, conflictMode: true }),
      width: 780,
      centered: true,
      tone: 'danger',
      showCancel: false,
      focusAction: 'confirm',
      get okText() { return uiText('ui.gotItVariant2') }
    })
    return Promise.resolve(false)
  }
  const [title, action] = mode === 'install'
    ? ['ui.installSharedModpack', 'ui.addToInstallationTasks']
    : mode === 'repair'
      ? ['ui.repairSharedModpack', 'ui.repairToTheSharedVersion']
      : ['ui.updateSharedModpack', 'ui.confirmUpdate']
  return confirmDialog({
    get title() { return uiText(title) },
    content: h(SourceModpackInspectionConfirmContent, { inspection }),
    width: 780,
    get okText() { return uiText(action) }
  })
}
