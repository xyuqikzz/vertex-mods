<script setup>
import {
  buildThunderstoreDependencyPreviewItems,
  parseThunderstorePackageFullName
} from '../thunderstore-dependency-preview.js'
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

const emit = defineEmits(['close', 'confirm', 'version-change'])

const { dialogProps, handleSelect, handleAction, handleClose } = useVersionInstallDialog(
  props,
  emit,
  {
    source: 'thunderstore',
    sourceLabel: 'Thunderstore',
    profileLabel: '配置',
    buildDependencies: buildThunderstoreDependencyPreviewItems,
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

</script>

<template>
  <InstallConfirmDialog
    v-bind="dialogProps"
    @update:selected-keys="handleSelect"
    @action="handleAction"
    @close="handleClose"
  />
</template>
