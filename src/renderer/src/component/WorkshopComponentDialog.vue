<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { VxDialogActions, VxModal, VxProgress } from '@renderer/component/vertex-ui'
import { workshopComponent } from '@renderer/store/workshopComponent.js'

const { t, locale } = useI18n()
const { open, status, pending, errorCode } = workshopComponent
const busy = computed(() => Boolean(pending.value || status.value?.progress))
const progress = computed(() => status.value?.progress)
const error = computed(() => errorCode.value || (!busy.value && status.value?.errorCode) ||
  (status.value && !status.value.supported ? 'component_platform_unsupported' : ''))
const percentage = computed(() => progress.value?.phase === 'downloading' && progress.value.total
  ? progress.value.received * 100 / progress.value.total : null)
const phase = computed(() => ['downloading', 'verifying', 'extracting'].includes(progress.value?.phase)
  ? progress.value.phase : 'checking')
const size = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 })
  .format((status.value?.size || 0) / 1_000_000))
const canCancel = computed(() => Boolean(progress.value || pending.value === 'download'))
const actions = computed(() => busy.value ? [] : [
  { key: 'import', text: t('workshopComponent.import'), disabled: !status.value?.supported },
  { key: 'openRelease', text: t('workshopComponent.openRelease') }
])
</script>

<template>
  <VxModal
    :model-value="open"
    :title="t('workshopComponent.title')"
    :content="t('workshopComponent.description', { size })"
    :close-on-overlay="false"
    :close-on-esc="!busy"
    :show-close="!busy"
    layer="confirm"
    @update:model-value="!$event && workshopComponent.dismiss()"
  >
    <div v-if="busy" class="workshop-progress" role="status">
      <p>{{ t(`workshopComponent.phases.${phase}`) }}</p>
      <VxProgress
        :value="percentage ?? 0"
        :indeterminate="percentage === null"
        :aria-label="t(`workshopComponent.phases.${phase}`)"
      />
    </div>
    <p v-if="error && !busy" class="workshop-error" role="alert">{{ t(`workshopComponent.errors.${error}`) }}</p>
    <template #footer>
      <VxDialogActions
        :show-cancel="!busy || canCancel"
        :show-confirm="!busy"
        :confirm-disabled="!status?.supported"
        :cancel-text="t(busy ? 'workshopComponent.cancel' : 'workshopComponent.later')"
        :confirm-text="t(error && status?.supported ? 'workshopComponent.retry' : 'workshopComponent.download')"
        :actions="actions"
        @cancel="busy ? workshopComponent.cancel() : workshopComponent.dismiss()"
        @confirm="workshopComponent.run('download')"
        @action="$event.key === 'import' ? workshopComponent.run('import') : workshopComponent.openRelease()"
      />
    </template>
  </VxModal>
</template>

<style scoped>
.workshop-progress {
  display: grid;
  gap: var(--space-2);
}

.workshop-progress p,
.workshop-error {
  margin: 0;
}

.workshop-error {
  color: var(--color-danger);
}
</style>
