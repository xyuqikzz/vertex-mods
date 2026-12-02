<script setup>
import { computed, onActivated, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { VxButton, VxProgress } from '@renderer/component/vertex-ui'
import ToolNotice from '@renderer/component/tool-page/ToolNotice.vue'
import { dlssComponent } from './component-state.js'

defineProps({ compact: Boolean })
const { t } = useI18n()
const { status, pending, errorCode, refreshStatus, run, cancel, openRelease } = dlssComponent
const progress = computed(() => status.value?.progress)
const busy = computed(() => Boolean(pending.value || progress.value))
const percent = computed(() => progress.value?.total > 0
  ? Math.min(100, Math.floor(progress.value.received * 100 / progress.value.total)) : null)
const statusText = computed(() => {
  if (progress.value?.phase === 'downloading') return percent.value === null
    ? t('dlssComponents.downloading') : t('dlssComponents.downloadProgress', { percent: percent.value })
  if (progress.value?.phase === 'extracting') return t('dlssComponents.extracting')
  if (progress.value?.phase === 'verifying') return t('dlssComponents.verifying')
  if (busy.value) {
    const action = progress.value?.action || pending.value
    if (action === 'download') return t('dlssComponents.checkingDownload')
    if (action === 'activate') return t('dlssComponents.activating')
    return t('dlssComponents.checking')
  }
  if (!status.value) return t('dlssComponents.checking')
  const key = !status.value.supported ? 'unsupported' : status.value.active ? 'active' : status.value.ready ? 'ready' : 'missing'
  return t(`dlssComponents.${key}`, { version: status.value.version })
})
const tone = computed(() => {
  if (errorCode.value && errorCode.value !== 'component_cancelled') return 'danger'
  if (busy.value) return 'progress'
  if (status.value?.active) return 'success'
  return 'info'
})

onMounted(refreshStatus)
onActivated(refreshStatus)
</script>

<template>
  <ToolNotice v-if="!compact || !status?.active" :tone="tone" class="dlss-component-notice">
    {{ errorCode && !busy ? t(`dlssComponents.errors.${errorCode}`) : statusText }}
    <template v-if="progress?.phase === 'downloading' && percent !== null" #detail>
      <VxProgress :value="percent" :aria-label="statusText" />
    </template>
    <template v-if="busy || !status?.active" #actions>
      <VxButton v-if="busy && progress?.action === 'download'" size="sm" variant="secondary" @click="cancel">
        {{ t('dlssComponents.cancel') }}
      </VxButton>
      <template v-else-if="!busy && status?.supported">
        <VxButton v-if="status.ready" size="sm" @click="run('activate')">
          {{ t('dlssComponents.activate') }}
        </VxButton>
        <template v-else>
          <VxButton size="sm" @click="run('download')">{{ t('dlssComponents.download') }}</VxButton>
          <VxButton size="sm" variant="secondary" @click="run('import')">{{ t('dlssComponents.import') }}</VxButton>
          <VxButton size="sm" variant="ghost" @click="openRelease">{{ t('dlssComponents.release') }}</VxButton>
        </template>
      </template>
      <VxButton v-else-if="!busy && !status && errorCode" size="sm" variant="secondary" @click="refreshStatus">
        {{ t('common.reload') }}
      </VxButton>
    </template>
  </ToolNotice>
</template>
