import { resolveUiMessage } from '@renderer/i18n/message.js'
import { clientI18n } from '@renderer/i18n/index.js'

export const uiText = (key, params) => clientI18n.i18n.global.t(key, params)

export function createId(prefix = 'ai') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export function createMessage(role, content, extra = {}) {
  return {
    id: createId('msg'),
    role,
    content: resolveUiMessage(content),
    ...(content?.messageKey ? content : {}),
    type: extra.type || 'text',
    createdAt: Date.now(),
    ...extra
  }
}
