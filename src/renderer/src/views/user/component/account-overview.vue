<script setup>
import { useI18n } from 'vue-i18n'
const { t: uiText } = useI18n()

import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { VxButton } from '@renderer/component/vertex-ui'
import { useUserStore } from '@renderer/store/userStore.js'
import { getUserAvatarInitial } from '../../../../../shared/account/user-avatar.js'

defineProps({
  loading: Boolean,
  failed: Boolean,
  busy: Boolean
})
const emit = defineEmits(['logout'])
const userStore = useUserStore()
const info = computed(() => userStore.userInfo)
const avatarFailed = ref(false)
const copied = ref(false)
let copiedTimer = null
const dateText = computed(() => {
  const date = new Date(info.value.createdAt)
  return info.value.createdAt && !Number.isNaN(date.getTime())
    ? date.toLocaleDateString('zh-CN')
    : uiText('ui.none')
})
watch(
  () => info.value.avatar,
  () => {
    avatarFailed.value = false
  }
)

async function copyId() {
  if (!info.value.id) return
  try {
    await navigator.clipboard.writeText(String(info.value.id))
    copied.value = true
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copied.value = false
    }, 1500)
  } catch {
    copied.value = false
  }
}
onBeforeUnmount(() => clearTimeout(copiedTimer))
</script>

<template>
  <aside
    class="account-sidebar"
    :aria-label="$t('ui.accountOverview')"
    :aria-busy="loading && !info.id"
  >
    <div class="account-identity">
      <template v-if="loading && !info.id">
        <span class="account-skeleton is-avatar"></span>
        <span class="account-skeleton is-title"></span>
        <span class="account-skeleton is-line"></span>
      </template>
      <template v-else>
        <span class="account-avatar is-lg" :class="{ 'is-muted': failed }">
          <img
            v-if="info.avatar && !avatarFailed"
            :src="info.avatar"
            :alt="$t('ui.currentAvatar')"
            @error="avatarFailed = true"
          />
          <span v-else :aria-label="$t('home.defaultAvatar')">{{
            getUserAvatarInitial(info.nickname)
          }}</span>
        </span>
        <p class="account-identity-name">{{ info.nickname || $t('home.myAccount') }}</p>
        <p v-if="failed" class="account-sync-tag">
          <span aria-hidden="true"></span>{{ $t('ui.detailsNotSynced') }}
        </p>
        <p v-else-if="info.email" class="account-identity-email" :title="info.email">
          {{ info.email }}
        </p>
      </template>
    </div>

    <div v-if="loading && !info.id" class="account-facts" aria-hidden="true">
      <span class="account-skeleton is-row"></span>
      <span class="account-skeleton is-row"></span>
    </div>
    <p v-else-if="failed" class="account-sidebar-hint">
      {{ $t('ui.loadYourAccountDetailsToViewYourEmailAndRegistration') }}
    </p>
    <dl v-else class="account-facts">
      <div v-if="info.id">
        <dt>{{ $t('ui.userID') }}</dt>
        <dd>
          <span class="account-mono">{{ info.id }}</span>
          <button
            class="account-icon-button"
            type="button"
            :aria-label="copied ? $t('ui.userIDCopied') : $t('ui.copyUserID')"
            :title="copied ? $t('ui.copiedVariant2') : $t('tools.copy')"
            @click="copyId"
          >
            <svg
              v-if="copied"
              class="is-copied"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.4"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M5 12l5 5L20 7"></path>
            </svg>
            <svg
              v-else
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <rect x="9" y="9" width="12" height="12" rx="2"></rect>
              <path d="M5 15V5a2 2 0 0 1 2-2h10"></path>
            </svg>
          </button>
          <span class="visually-hidden" role="status">{{
            copied ? $t('ui.userIDCopied') : ''
          }}</span>
        </dd>
      </div>
      <div>
        <dt>{{ $t('ui.registeredOn') }}</dt>
        <dd>{{ dateText }}</dd>
      </div>
    </dl>

    <div class="account-sidebar-footer">
      <VxButton
        class="account-logout-button"
        variant="secondary"
        size="sm"
        block
        :disabled="busy || loading"
        @click="emit('logout')"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"></path>
          <path d="M10 17l-5-5 5-5"></path>
          <path d="M5 12h11"></path>
        </svg>
        {{ $t('steamAccount.signOut') }}
      </VxButton>
    </div>
  </aside>
</template>
