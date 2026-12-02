<script setup>
import { useI18n } from 'vue-i18n'
import { VxButton } from '@renderer/component/vertex-ui'

defineProps({
  operation: Object,
  restoreBusy: String,
  restoreError: String
})
defineEmits(['restore'])
const { t } = useI18n()
</script>

<template>
  <small v-if="operation?.fileRecoveryRequired" role="alert">{{
    t('mcp.management.fileRecovery')
  }}</small>
  <details v-if="operation?.steps?.length">
    <summary>{{ t('mcp.management.steps') }}</summary>
    <span
      v-for="(step, i) in [...operation.steps, ...(operation.restored || [])]"
      :key="i"
      class="mcp-step"
    >
      #{{ step.id }} · {{ t('mcp.management.' + step.status) }}
    </span>
  </details>
  <VxButton
    v-if="operation?.recoveryAvailable"
    size="sm"
    :disabled="!!restoreBusy"
    @click="$emit('restore', operation.id)"
    >{{ t('mcp.toolNames.profile_restore') }}</VxButton
  >
  <small v-if="restoreError && operation?.recoveryAvailable" role="alert">{{
    t('mcp.errors.' + restoreError)
  }}</small>
</template>

<style scoped>
.mcp-step {
  display: block;
}
</style>
