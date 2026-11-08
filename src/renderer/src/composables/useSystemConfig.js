import { getModioApiConfig } from '../utils/modio-api.js'
import { normalizeNexusApiConfig } from '../utils/nexus-api-config.js'
import { normalizeAiTranslationConfig } from '../../../shared/translation/ai-translation-config.js'
import { requestSystemConfigSettings } from '../utils/config-request.js'

export function normalizeSourceSystemConfig(
  data,
  { nexus = false, modio = false, translation = true } = {}
) {
  const target = data && typeof data === 'object' ? data : {}
  return {
    ...target,
    ...(nexus
      ? {
          nexusApi: normalizeNexusApiConfig(
            target.nexusApi && typeof target.nexusApi === 'object' ? target.nexusApi : {}
          )
        }
      : {}),
    ...(modio
      ? {
          modioApi: getModioApiConfig(
            target.modioApi && typeof target.modioApi === 'object' ? target.modioApi : {}
          )
        }
      : {}),
    ...(translation ? { aiTranslation: normalizeAiTranslationConfig(target.aiTranslation) } : {})
  }
}

// 不缓存配置快照；来源页面继续按原来的事件和进入时机刷新。
export function useSystemConfig({
  state,
  normalize = normalizeSourceSystemConfig,
  resolve = (value) => value
}) {
  async function load() {
    state.value = await resolve(normalize(await requestSystemConfigSettings({})))
    return state.value
  }
  return { load }
}
