import { clientI18n } from '@renderer/i18n/index.js'
import { uiMessage } from '@renderer/i18n/message.js'
import { $message } from '@renderer/common/message.js'

const uiText = (key, params) => clientI18n.i18n.global.t(key, params)

// 进入模组管理页：先登记当前管理的游戏，再带上非空参数跳转。
export function navigateToModManagement({
  router,
  gameStore,
  source,
  sourceId,
  managedGame = {},
  query = {}
}) {
  gameStore.setCurrentManagedGame({
    sourceId,
    is_server_installed: 0,
    server_install_mod_type: 0,
    sourceType: source,
    ...managedGame
  })
  router.push({
    name: 'GameModManagement',
    params: { source, id: sourceId },
    query: Object.fromEntries(
      Object.entries({ source, sourceId, ...query }).filter(
        ([, value]) => String(value || '').trim() !== ''
      )
    )
  })
}

// 准备整合包更新快照并打开更新弹窗。busyFlags 的第一个用于防重复点击，结束后全部复位。
export async function openSourceModpackUpdate({ busyFlags, prepareSnapshot, modal, sourceLabel }) {
  if (busyFlags[0].value) return
  busyFlags.forEach((flag) => {
    flag.value = true
  })
  try {
    const snapshot = await prepareSnapshot()
    modal.value = { open: true, snapshot }
  } catch (error) {
    console.error(`准备 ${sourceLabel} 分享更新失败`, error)
    $message.error(
      uiMessage('ui.couldNotUpdateShareValue', {
        value1: String(error?.message || uiText('tools.unknownError'))
      })
    )
  } finally {
    busyFlags.forEach((flag) => {
      flag.value = false
    })
  }
}
