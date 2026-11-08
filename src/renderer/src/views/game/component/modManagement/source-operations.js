import { onScopeDispose, watch } from 'vue'
import { canTranslateModContent } from '../../../../i18n/content.js'
import { clientI18n } from '../../../../i18n/index.js'

const t = (key, params) => clientI18n.i18n.global.t(key, params)

export function setSourceOperationLoading(state, key, loading) {
  if (!key) return
  const next = { ...state.value }
  if (loading) next[key] = true
  else delete next[key]
  state.value = next
}

export function getTranslatedModText(value, original, enabled, comparable = (text) => text) {
  if (!enabled) return ''
  const translated = String(value || '').trim()
  return translated && comparable(translated) !== comparable(original) ? translated : ''
}

export function useInstalledModTranslations({ systemConfig, enabled, queryCache }) {
  let generation = 0
  let disposed = false
  watch(
    canTranslateModContent,
    () => {
      generation++
    },
    { flush: 'sync' }
  )
  onScopeDispose(() => {
    disposed = true
    generation++
  })
  async function hydrate({ source, list, buildItems, state, getToken, advanceToken }) {
    const token = advanceToken()
    const version = generation
    if (disposed || !canTranslateModContent() || !enabled()) return
    const items = buildItems(Array.isArray(list) ? list : [])
    if (!items.length) return
    try {
      const result = await queryCache({
        systemConfig: systemConfig(),
        source,
        scene: 'mod_list_card',
        items
      })
      if (disposed || !canTranslateModContent() || version !== generation || token !== getToken())
        return
      const next = { ...state.value }
      result.forEach((text, key) => {
        const safeKey = String(key || '').trim()
        if (safeKey) next[safeKey] = String(text || '').trim()
      })
      state.value = next
    } catch (error) {
      console.warn('[模组管理] 翻译缓存读取失败', source, error)
    }
  }
  return { hydrate }
}

export async function runSourceUninstall(item, adapter) {
  const id = adapter.id(item)
  if (!id || adapter.isBusy(id)) return
  const blocked = adapter.blockedReason?.(item)
  if (blocked) {
    adapter.message.warning(blocked)
    return
  }
  adapter.setLoading(id, true)
  try {
    const result = await adapter.execute(item, id)
    if (!result?.success) {
      if (adapter.warnOnFailure) {
        adapter.message.warning(result?.message || t('ui.uninstallFailed'))
        return result
      }
      throw new Error(String(result?.message || t('ui.uninstallFailed')))
    }
    adapter.message[result.warning && adapter.showWarning ? 'warning' : 'success'](
      result.message || t('modOperations.uninstalled')
    )
    await adapter.refresh()
    return result
  } catch (error) {
    adapter.message.error(
      adapter.errorMessage
        ? adapter.errorMessage(error)
        : String(error?.message || t('ui.uninstallFailed'))
    )
    return { success: false }
  } finally {
    adapter.setLoading(id, false)
  }
}

export async function runSourceBulkUninstall(items, { loading, execute, refresh, showResult }) {
  if (loading.value) return
  loading.value = true
  try {
    const result = await execute([...items])
    await refresh()
    showResult?.(result)
    return result
  } finally {
    loading.value = false
  }
}

export function confirmSourceUninstall({ open, describe, execute, getScope, batch = false }) {
  const scope = getScope()
  return open(() => ({
    tone: 'danger',
    toneLabel: t(batch ? 'modOperations.batchDelete' : 'modOperations.deleteConfirmation'),
    confirmText: t(batch ? 'ui.deleteAll' : 'ui.confirmDeletion'),
    cancelText: t(batch ? 'ui.cancel' : 'ui.keepMod'),
    focusAction: 'cancel',
    ...describe(),
    onConfirm() {
      if (getScope() !== scope) throw new Error(t('modOperations.contextChanged'))
      return execute()
    }
  }))
}

/**
 * 批量启用 / 禁用的确认弹窗。语气、按钮、来源与数量标签、"配置 / 目标操作"明细和默认影响说明在这里统一（双语）；
 * 各来源只提供标题、描述、额外标签 / 明细 / 影响和执行逻辑。确认时校验游戏与配置没有变化，执行期间锁定 loading。
 */
export function confirmSourceBulkToggle({
  open,
  build,
  enable,
  sourceLabel,
  profileLabelKey = 'modOperations.managedProfile',
  profileName,
  count,
  describe,
  getScope,
  loading,
  execute
}) {
  const scope = getScope()
  return open(() => {
    const action = t(enable ? 'ui.enable' : 'ui.disable')
    const content = describe(action)
    return {
      tone: enable ? 'default' : 'warning',
      toneLabel: t('ui.batchActionValue', { value1: action }),
      title: content.title,
      subtitle: content.subtitle,
      description: content.description,
      confirmText: t('ui.confirmValue', { value1: action }),
      cancelText: t('ui.cancel'),
      tags: [
        build.tag(sourceLabel, 'default'),
        build.tag(t('ui.valueMods', { value1: count }), enable ? 'success' : 'warning'),
        ...(content.tags || [])
      ],
      details: [
        build.detail(t(profileLabelKey), profileName),
        build.detail(t('modOperations.targetAction'), t('ui.batchActionValue', { value1: action })),
        ...(content.details || [])
      ],
      impacts: content.impacts || [
        build.impact(
          t(enable ? 'modOperations.inactiveWillBeEnabled' : 'modOperations.activeWillBeDisabled'),
          enable ? 'success' : 'warning'
        ),
        build.impact(t('modOperations.targetStateSkipped'))
      ],
      async onConfirm() {
        if (getScope() !== scope) throw new Error(t('modOperations.contextChanged'))
        if (loading?.value) return
        if (loading) loading.value = true
        try {
          return await execute()
        } finally {
          if (loading) loading.value = false
        }
      }
    }
  })
}
