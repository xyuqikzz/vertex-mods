<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { parseThunderstorePackageFullName } from '../../../../../../shared/sources/thunderstore-identifiers.js'
import { buildThunderstoreDependencyPreview } from '../thunderstore-dependency-preview.js'
import InstallConfirmDialog from '@views/game/component/install-confirm/InstallConfirmDialog.vue'
import { useVersionInstallDialog } from '@views/game/component/install-confirm/useVersionInstallDialog.js'

const props = defineProps({
  systemConfig: { type: Object, default: () => ({}) },
  open: {
    type: Boolean,
    default: false
  },
  modalState: {
    type: Object,
    default: () => ({})
  },
  activeProfileName: {
    type: String,
    default: ''
  },
  gameName: {
    type: String,
    default: ''
  }
})

const emit = defineEmits(['close', 'confirm', 'version-change', 'resolve-plan'])

const { t } = useI18n()
const { dialogProps, handleSelect, handleAction, handleClose } = useVersionInstallDialog(
  props,
  emit,
  {
    source: 'thunderstore',
    sourceLabel: 'Thunderstore',
    get profileLabel() { return t('ui.configuration') },
    resolvedDependencies: modal => buildThunderstoreDependencyPreview(modal, t),
    resolveName: (item, fullName) =>
      item?.name ||
      item?.displayName ||
      item?.packageName ||
      parseThunderstorePackageFullName(fullName).packageName ||
      '--',
    resolveOwner: (item, fullName) =>
      item?.owner ||
      item?.ownerName ||
      item?.namespace ||
      parseThunderstorePackageFullName(fullName).namespace ||
      ''
  }
)

const nextPolicy = computed(() => props.modalState.dependencyPolicy === 'declared' ? 'latest' : 'declared')
const policyNotice = computed(() => {
  const modal = props.modalState
  return {
    text: modal.planError ? t(modal.planError.key, modal.planError.params || {}) : t(modal.dependencyPolicy === 'declared'
      ? 'modBrowser.dependencyPolicyDeclared' : 'modBrowser.dependencyPolicyLatest'),
    tone: modal.planError ? 'warning' : 'info',
    actionText: t(nextPolicy.value === 'declared' ? 'modBrowser.useDeclared' : 'modBrowser.useLatest')
  }
})
</script>

<template>
  <InstallConfirmDialog
    v-bind="dialogProps"
    :notice="policyNotice"
    :dependencies="modalState.planError ? null : dialogProps.dependencies"
    :actions="modalState.planError ? [{ key: 'retry', label: t('tools.retry'), variant: 'primary' }] : dialogProps.actions"
    @update:selected-keys="handleSelect"
    @action="key => key === 'retry' ? emit('resolve-plan', modalState.dependencyPolicy) : handleAction(key)"
    @notice-action="emit('resolve-plan', nextPolicy)"
    @close="handleClose"
  />
</template>
