import { confirmDialog } from '@renderer/common/confirm-dialog.js'
import { clientI18n } from '@renderer/i18n/index.js'

const uiText = (key, params) => clientI18n.i18n.global.t(key, params)

/**
 * 管理本地模组前先确认游戏目录：已识别就直接打开管理面板；否则提示先绑定游戏根目录。
 * 绑定结果交给 shouldOpenAfterBind 判断是否接着打开（各来源绑定流程和就绪判断不同）。
 */
export function openLocalModsWithGameRootCheck({
  isBusy,
  isGameReady,
  openManager,
  bindGameRoot,
  shouldOpenAfterBind
}) {
  if (isBusy()) {
    return
  }
  if (isGameReady()) {
    openManager({ action: 'manage-local-mod' })
    return
  }
  confirmDialog({
    get title() {
      return uiText('ui.noGameDetected')
    },
    get content() {
      return uiText('ui.bindGameRootFirstToManageLocalMods')
    },
    get okText() {
      return uiText('ui.chooseFolder')
    },
    get cancelText() {
      return uiText('ui.cancel')
    },
    async onOk() {
      const result = await bindGameRoot()
      if (shouldOpenAfterBind(result)) {
        openManager({ action: 'manage-local-mod' })
      }
    }
  })
}
