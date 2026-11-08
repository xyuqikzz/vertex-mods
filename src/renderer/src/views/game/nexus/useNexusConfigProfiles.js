import { computed, onScopeDispose, ref, watch } from 'vue'
import {
  CLONE_PLAYER_INSTALL_CONFIG,
  CREATE_PLAYER_INSTALL_CONFIG,
  DELETE_PLAYER_INSTALL_CONFIG,
  GET_INSTALL_CONFIG_DETAIL,
  GET_INSTALL_CONFIG_OFFICIAL_LIST,
  GET_INSTALL_CONFIG_PLAYER_LIST,
  GET_INSTALL_CONFIG_SUPPORT_RULES,
  GET_MY_INSTALL_CONFIG_DETAIL,
  GET_MY_INSTALL_CONFIG_STATUS,
  UPDATE_PLAYER_INSTALL_CONFIG,
  USE_INSTALL_CONFIG_PROFILE
} from '@renderer/api/modules/game.js'
import {
  buildInstallConfigQueryParams,
  buildPlayerInstallConfigPayload,
  hasUsableInstallConfigContext,
  normalizeInstallConfigPage,
  normalizeInstallConfigProfile
} from './nexus-config-profile-utils.js'

function normalizeMyStatus(payload = {}) {
  const source = payload && typeof payload === 'object' ? payload : {}
  return {
    uploaded: !!source?.uploaded,
    profileId: Number(source?.profileId || 0) || null,
    sourcePlatform: String(source?.sourcePlatform || 'nexus').trim() || 'nexus',
    gameKey: String(source?.gameKey || '').trim()
  }
}

function createEmptySupportInfo(sourcePlatform = 'nexus') {
  return {
    sourcePlatform,
    gameKey: '',
    nexusGameId: null,
    officialCount: 0,
    playerCount: 0,
    defaultOfficialProfileId: null
  }
}

export function useNexusConfigProfiles(options = {}) {
  const sectionErrors = ref({})
  const loadFailed = computed(() => Object.values(sectionErrors.value).some(Boolean))
  const serials = {}
  let disposed = false
  onScopeDispose(() => { disposed = true })
  const officialLoading = ref(false)
  const officialList = ref([])
  const playerLoading = ref(false)
  const playerPageData = ref(normalizeInstallConfigPage())
  const supportLoading = ref(false)
  const supportInfo = ref(createEmptySupportInfo())
  const myStatusLoading = ref(false)
  const myStatus = ref(normalizeMyStatus())

  const gameContext = computed(() => {
    const source =
      typeof options?.getGameContext === 'function' ? options.getGameContext() : options?.gameContext
    return source && typeof source === 'object' ? source : {}
  })

  const isLoggedIn = computed(() => {
    if (typeof options?.isLoggedIn === 'function') {
      return !!options.isLoggedIn()
    }
    return !!options?.loggedIn
  })

  const queryParams = computed(() => buildInstallConfigQueryParams(gameContext.value))
  const querySignature = computed(() => JSON.stringify(queryParams.value))

  async function readSection(key, loading, request, apply, currentValue) {
    const serial = (serials[key] || 0) + 1
    serials[key] = serial
    const signature = querySignature.value
    const current = () => !disposed && serials[key] === serial && signature === querySignature.value
    loading.value = true
    sectionErrors.value = { ...sectionErrors.value, [key]: false }
    try {
      const response = await request()
      if (current()) apply(response)
    } catch {
      if (current()) sectionErrors.value = { ...sectionErrors.value, [key]: true }
    } finally {
      if (current()) loading.value = false
    }
    return currentValue()
  }
async function loadOfficialList() {
  if (!hasUsableInstallConfigContext(gameContext.value)) {
    officialList.value = []
    return []
  }
  return readSection(
    'official',
    officialLoading,
    () => GET_INSTALL_CONFIG_OFFICIAL_LIST(queryParams.value),
    (response) => {
      officialList.value = Array.isArray(response)
        ? response.map((item) => normalizeInstallConfigProfile(item))
        : []
    },
    () => officialList.value
  )
}

  async function loadPlayerList(page = 1, size = playerPageData.value.size || 10) {
    if (!hasUsableInstallConfigContext(gameContext.value)) {
      playerPageData.value = normalizeInstallConfigPage({
        current: page,
        size,
        total: 0,
        records: []
      })
      return playerPageData.value
    }
    return readSection(
      'player',
      playerLoading,
      () =>
        GET_INSTALL_CONFIG_PLAYER_LIST({
          ...queryParams.value,
          page,
          size
        }),
      (response) => {
        playerPageData.value = normalizeInstallConfigPage(response)
      },
      () => playerPageData.value
    )
  }

  async function loadSupportInfo() {
    if (!hasUsableInstallConfigContext(gameContext.value)) {
      supportInfo.value = createEmptySupportInfo(queryParams.value?.sourcePlatform)
      return supportInfo.value
    }
    return readSection(
      'support',
      supportLoading,
      () => GET_INSTALL_CONFIG_SUPPORT_RULES(queryParams.value),
      (response) => {
        supportInfo.value = {
          ...createEmptySupportInfo(queryParams.value?.sourcePlatform),
          ...(response && typeof response === 'object' ? response : {})
        }
      },
      () => supportInfo.value
    )
  }

  async function loadMyStatus() {
    if (!isLoggedIn.value || !hasUsableInstallConfigContext(gameContext.value)) {
      myStatus.value = normalizeMyStatus({
        sourcePlatform: queryParams.value?.sourcePlatform
      })
      return myStatus.value
    }
    return readSection(
      'mine',
      myStatusLoading,
      () => GET_MY_INSTALL_CONFIG_STATUS(queryParams.value),
      (response) => {
        myStatus.value = normalizeMyStatus(response)
      },
      () => myStatus.value
    )
  }

  async function reloadAll(options = {}) {
    const resetPlayerPage = options?.resetPlayerPage !== false
    const targetPage = resetPlayerPage ? 1 : playerPageData.value.current || 1
    const targetSize = playerPageData.value.size || 10
    if (resetPlayerPage) {
      playerPageData.value = {
        ...playerPageData.value,
        current: 1
      }
    }

    await Promise.all([loadOfficialList(), loadPlayerList(targetPage, targetSize), loadSupportInfo()])
    await loadMyStatus()
  }

  async function loadProfileDetail(profileId, includeMine = false) {
    const response = includeMine
      ? await GET_MY_INSTALL_CONFIG_DETAIL(profileId)
      : await GET_INSTALL_CONFIG_DETAIL(profileId, true)
    return normalizeInstallConfigProfile(response)
  }

  async function useProfile(profileId) {
    const useResult = await USE_INSTALL_CONFIG_PROFILE(profileId)
    const detail = await GET_INSTALL_CONFIG_DETAIL(profileId, true)
    return {
      useResult,
      detail: normalizeInstallConfigProfile(detail)
    }
  }

  async function savePlayerProfile(draft = {}) {
    const payload = buildPlayerInstallConfigPayload(draft, gameContext.value)
    const profileId = Number(draft?.id || 0)
    const response =
      profileId > 0
        ? await UPDATE_PLAYER_INSTALL_CONFIG(profileId, payload)
        : await CREATE_PLAYER_INSTALL_CONFIG(payload)
    await reloadAll({
      resetPlayerPage: false
    })
    return normalizeInstallConfigProfile(response)
  }

  async function clonePlayerProfile(profileId, draft = {}) {
    const payload = draft && Object.keys(draft).length ? buildPlayerInstallConfigPayload(draft, gameContext.value) : {}
    const response = await CLONE_PLAYER_INSTALL_CONFIG(profileId, payload)
    await reloadAll({
      resetPlayerPage: false
    })
    return normalizeInstallConfigProfile(response)
  }

  async function deletePlayerProfile(profileId) {
    await DELETE_PLAYER_INSTALL_CONFIG(profileId)
    await reloadAll({
      resetPlayerPage: false
    })
  }

  watch(
    querySignature,
    async () => {
      officialList.value = []
      playerPageData.value = normalizeInstallConfigPage()
      supportInfo.value = createEmptySupportInfo(queryParams.value?.sourcePlatform)
      myStatus.value = normalizeMyStatus()
      officialLoading.value = playerLoading.value = supportLoading.value = myStatusLoading.value = false
      sectionErrors.value = {}
      await reloadAll()
    },
    {
      immediate: true
    }
  )

  watch(
    () => isLoggedIn.value,
    async () => {
      await loadMyStatus()
    }
  )

  return {
    loadFailed,
    officialLoading,
    officialList,
    playerLoading,
    playerPageData,
    supportLoading,
    supportInfo,
    myStatusLoading,
    myStatus,
    loadPlayerList,
    loadProfileDetail,
    loadMyStatus,
    reloadAll,
    savePlayerProfile,
    clonePlayerProfile,
    deletePlayerProfile,
    useProfile,
    loadMyProfileDetail: async (profileId) => loadProfileDetail(profileId, true)
  }
}
