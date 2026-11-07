<script setup>
// 多来源模组「配置方案」面板（外壳是 mod-source-profile-modal 里的 VxModal）。
// 方案列表：单选圆点 + 名称，当前方案浅蓝底；新建、重命名都在列表里直接输入。
// 分享与导入：在线分享 / 离线安装包两行，未登录时分享、更新置灰并给出登录入口。
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { $message } from '@renderer/common/message.js'
import { useUserStore } from '@renderer/store/userStore.js'
import UserLogin from '@renderer/component/auth/user-login.vue'
import ToolIcon from '@renderer/component/tool-page/ToolIcon.vue'
import ToolNotice from '@renderer/component/tool-page/ToolNotice.vue'
import VxButton from '@renderer/component/vertex-ui/VxButton.vue'
import { uiMessage } from '../../../../i18n/message.js'

const { t: uiText } = useI18n()
const userStore = useUserStore()

const props = defineProps({
  showTransferActions: { type: Boolean, default: true },
  activeProfileName: { type: String, default: '' },
  profileOptions: { type: Array, default: () => [] },
  profileModCount: { type: Number, default: 0 },
  profileSwitching: { type: Boolean, default: false },
  profileOperationLocked: { type: Boolean, default: false },
  sharingProfile: { type: Boolean, default: false },
  importingProfile: { type: Boolean, default: false },
  // 导出离线包前需要整理条目并签名；从文件导入需要选择并识别文件
  exportingFile: { type: Boolean, default: false },
  importingFile: { type: Boolean, default: false },
  batchInstallingFromProfile: { type: Boolean, default: false },
  showNamespaceHint: { type: Boolean, default: false },
  createProfileLoading: { type: Boolean, default: false },
  profileNameMaxLength: { type: Number, default: 32 }
})

const emit = defineEmits([
  'close',
  'switch-profile',
  'rename-profile',
  'delete-profile',
  'create-profile',
  'confirm-create-profile',
  'share-profile',
  'update-profile',
  'import-profile',
  'export-file',
  'import-file'
])

const userLoginRef = ref(null)
const isLoggedIn = computed(() => Boolean(userStore.isLogin))

// 切换、批量安装进行中时，方案增删改和分享导入都不可用。
const listLocked = computed(() => props.profileOperationLocked || props.profileSwitching)
const transferLocked = computed(() => props.profileSwitching || props.batchInstallingFromProfile)

function normalizeValue(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
}

function isActiveProfileValue(value) {
  return normalizeValue(value) === normalizeValue(props.activeProfileName)
}

function getOptionName(option = {}) {
  return String(option?.name || option?.value || option?.label || '').trim()
}

// ─── 切换 ───
const pendingSwitchValue = ref('')

const switchingTitle = computed(() => {
  const option = props.profileOptions.find(
    (item) => normalizeValue(item?.value) === normalizeValue(pendingSwitchValue.value)
  )
  return option
    ? uiText('profilePanel.switchingTo', { name: option.label || getOptionName(option) })
    : uiText('profilePanel.switchingGeneric')
})

function isSwitchTarget(value) {
  return (
    props.profileSwitching &&
    Boolean(pendingSwitchValue.value) &&
    normalizeValue(value) === normalizeValue(pendingSwitchValue.value)
  )
}

function handleSwitch(value) {
  if (listLocked.value) return
  pendingSwitchValue.value = String(value || '')
  emit('switch-profile', value)
}

watch(
  () => props.profileSwitching,
  (switching) => {
    if (!switching) pendingSwitchValue.value = ''
  }
)

// ─── 新建（行内） ───
const showCreateInput = ref(false)
const newProfileName = ref('')
const createInputRef = ref(null)

function openCreateInput() {
  if (listLocked.value) return
  cancelRename()
  showCreateInput.value = true
  newProfileName.value = ''
  nextTick(() => createInputRef.value?.focus())
}

function cancelCreate() {
  showCreateInput.value = false
  newProfileName.value = ''
}

function confirmCreate() {
  const name = newProfileName.value.trim()
  if (!name || props.createProfileLoading) return
  emit('confirm-create-profile', name)
}

function handleCreateKeydown(event) {
  if (event.key === 'Enter') {
    event.preventDefault()
    confirmCreate()
  } else if (event.key === 'Escape') {
    // 只收起输入行，不关闭整个弹窗。
    event.stopPropagation()
    cancelCreate()
  }
}

// 新方案出现在列表里就说明创建成功，收起输入行。
watch(
  () => props.profileOptions.length,
  (count, previousCount) => {
    if (showCreateInput.value && count > previousCount) cancelCreate()
  }
)

// ─── 重命名（行内） ───
const renamingProfileValue = ref('')
const renameProfileName = ref('')
const renameInputRef = ref(null)

function openRenameInput(option = {}) {
  if (listLocked.value) return
  cancelCreate()
  renamingProfileValue.value = String(option?.value || '').trim()
  renameProfileName.value = getOptionName(option)
  nextTick(() => {
    const input = Array.isArray(renameInputRef.value)
      ? renameInputRef.value[0]
      : renameInputRef.value
    input?.focus()
    input?.select()
  })
}

function cancelRename() {
  renamingProfileValue.value = ''
  renameProfileName.value = ''
}

function confirmRename() {
  const profileName = renamingProfileValue.value
  const name = renameProfileName.value.trim()
  if (!profileName || !name) return
  emit('rename-profile', { profileName, name })
  cancelRename()
}

function handleRenameKeydown(event) {
  if (event.key === 'Enter') {
    event.preventDefault()
    confirmRename()
  } else if (event.key === 'Escape') {
    event.stopPropagation()
    cancelRename()
  }
}

function handleDeleteProfile(value) {
  if (listLocked.value || isActiveProfileValue(value)) return
  emit('delete-profile', value)
}

// ─── 分享与导入 ───
function openLogin() {
  userLoginRef.value?.open?.()
}

function handleShareProfile() {
  if (!isLoggedIn.value) {
    $message.warning(uiMessage('ui.signInToShare'))
    return
  }
  emit('share-profile')
}

function handleUpdateProfile() {
  if (!isLoggedIn.value) {
    $message.warning(uiMessage('ui.signInToUpdateAShare'))
    return
  }
  emit('update-profile')
}
</script>

<template>
  <div class="profile-panel">
    <ToolNotice v-if="showNamespaceHint" tone="info">
      {{ $t('ui.switchingProfilesOnlyChangesWhereNewInstallationsBelongExistingMods') }}
    </ToolNotice>

    <ToolNotice v-if="profileSwitching" tone="progress" :title="switchingTitle">
      {{ $t('profilePanel.switchingLocked') }}
    </ToolNotice>

    <section class="profile-panel__section" aria-labelledby="profile-panel-list-title">
      <div class="profile-panel__head">
        <div class="profile-panel__heading">
          <span id="profile-panel-list-title" class="profile-panel__label">
            {{ $t('profilePanel.allProfiles') }}
          </span>
          <span class="profile-panel__count">{{ profileOptions.length }}</span>
        </div>
        <VxButton
          v-if="!showCreateInput"
          variant="secondary"
          size="sm"
          :disabled="listLocked"
          @click="openCreateInput"
        >
          <span class="profile-btn">
            <ToolIcon name="plus" :size="14" />
            {{ $t('profilePanel.newProfile') }}
          </span>
        </VxButton>
      </div>

      <div class="profile-list" role="list">
        <div
          v-for="option in profileOptions"
          :key="option.value"
          class="profile-row"
          :class="{ 'is-active': isActiveProfileValue(option.value) }"
          role="listitem"
          :aria-current="isActiveProfileValue(option.value) ? 'true' : undefined"
        >
          <span class="profile-row__radio" aria-hidden="true"></span>

          <div v-if="renamingProfileValue === option.value" class="profile-row__edit">
            <label class="profile-input">
              <input
                ref="renameInputRef"
                v-model="renameProfileName"
                type="text"
                :maxlength="profileNameMaxLength"
                :disabled="listLocked"
                :aria-label="$t('ui.renameProfileValue', { value1: getOptionName(option) })"
                @keydown="handleRenameKeydown"
              />
              <span class="profile-input__count" aria-hidden="true">
                {{ renameProfileName.length }}/{{ profileNameMaxLength }}
              </span>
            </label>
            <button
              type="button"
              class="profile-icon-btn is-confirm"
              :disabled="!renameProfileName.trim() || listLocked"
              :aria-label="$t('ui.confirmRename')"
              @click="confirmRename"
            >
              <ToolIcon name="check" :size="16" />
            </button>
            <button
              type="button"
              class="profile-icon-btn"
              :aria-label="$t('ui.cancelRename')"
              @click="cancelRename"
            >
              <ToolIcon name="close" :size="14" />
            </button>
          </div>

          <div v-else class="profile-row__main">
            <span class="profile-row__name" :title="option.label">{{ option.label }}</span>
            <span v-if="option.isDefault" class="profile-row__tag">
              {{ $t('profilePanel.defaultTag') }}
            </span>
          </div>

          <div
            v-if="renamingProfileValue !== option.value"
            class="profile-row__actions"
            :class="{
              'is-dimmed':
                profileSwitching &&
                !isActiveProfileValue(option.value) &&
                !isSwitchTarget(option.value)
            }"
          >
            <span v-if="isActiveProfileValue(option.value)" class="profile-row__status">
              <ToolIcon name="check" :size="14" />
              {{ $t('profilePanel.inUse', { count: profileModCount }, profileModCount) }}
            </span>
            <span v-else-if="isSwitchTarget(option.value)" class="profile-row__status">
              <span class="profile-spinner" aria-hidden="true"></span>
              {{ $t('ui.switching') }}
            </span>
            <VxButton
              v-else
              variant="secondary"
              size="sm"
              :disabled="listLocked"
              @click="handleSwitch(option.value)"
            >
              {{ $t('ui.switch') }}
            </VxButton>

            <button
              type="button"
              class="profile-icon-btn"
              :disabled="listLocked"
              :aria-label="$t('ui.renameProfileValue', { value1: getOptionName(option) })"
              @click="openRenameInput(option)"
            >
              <ToolIcon name="edit" :size="15" />
            </button>
            <button
              v-if="!option.isDefault && !isActiveProfileValue(option.value)"
              type="button"
              class="profile-icon-btn is-danger"
              :disabled="listLocked"
              :aria-label="$t('ui.deleteProfileValue', { value1: option.label })"
              @click="handleDeleteProfile(option.value)"
            >
              <ToolIcon name="trash" :size="15" />
            </button>
            <span v-else class="profile-icon-spacer" aria-hidden="true"></span>
          </div>
        </div>

        <div v-if="showCreateInput" class="profile-row is-create">
          <span class="profile-row__radio is-dashed" aria-hidden="true"></span>
          <label class="profile-input">
            <input
              ref="createInputRef"
              v-model="newProfileName"
              type="text"
              :maxlength="profileNameMaxLength"
              :placeholder="$t('profilePanel.newProfileName')"
              :aria-label="$t('profilePanel.newProfileName')"
              :disabled="createProfileLoading"
              @keydown="handleCreateKeydown"
            />
            <span class="profile-input__count" aria-hidden="true">
              {{ newProfileName.length }}/{{ profileNameMaxLength }}
            </span>
          </label>
          <VxButton
            size="sm"
            :loading="createProfileLoading"
            :disabled="!newProfileName.trim()"
            @click="confirmCreate"
          >
            {{ $t('ui.create') }}
          </VxButton>
          <VxButton
            variant="ghost"
            size="sm"
            :disabled="createProfileLoading"
            @click="cancelCreate"
          >
            {{ $t('ui.cancel') }}
          </VxButton>
        </div>

        <div v-if="!profileOptions.length && !showCreateInput" class="profile-list__empty">
          {{ $t('ui.noProfiles') }}
        </div>
      </div>

      <p v-if="showCreateInput" class="profile-panel__hint">
        {{ $t('profilePanel.createHint', { max: profileNameMaxLength }) }}
      </p>
    </section>

    <section
      v-if="showTransferActions"
      class="profile-panel__section"
      aria-labelledby="profile-panel-transfer-title"
    >
      <div id="profile-panel-transfer-title" class="profile-panel__label">
        {{ $t('profilePanel.transferTitle') }}
      </div>

      <div class="profile-transfer">
        <div class="profile-transfer__row">
          <div class="profile-transfer__text">
            <div class="profile-transfer__title">{{ $t('profilePanel.onlineTitle') }}</div>
            <p v-if="isLoggedIn" class="profile-transfer__desc">
              {{ $t('profilePanel.onlineDesc') }}
            </p>
            <p v-else class="profile-transfer__desc">
              {{ $t('profilePanel.onlineSignedOut') }}
              <button type="button" class="profile-link" @click="openLogin">
                {{ $t('profilePanel.signIn') }}
              </button>
            </p>
          </div>
          <div class="profile-transfer__actions">
            <VxButton
              variant="secondary"
              size="sm"
              :loading="sharingProfile"
              :disabled="transferLocked || !isLoggedIn"
              @click="handleShareProfile"
            >
              <span class="profile-btn">
                <ToolIcon name="share" :size="14" />
                {{ $t('ui.shareCurrentProfile') }}
              </span>
            </VxButton>
            <VxButton
              v-if="profileModCount > 0"
              variant="secondary"
              size="sm"
              :loading="sharingProfile"
              :disabled="transferLocked || !isLoggedIn"
              @click="handleUpdateProfile"
            >
              <span class="profile-btn">
                <ToolIcon name="refresh" :size="14" />
                {{ $t('ui.updateExistingShare') }}
              </span>
            </VxButton>
            <VxButton
              variant="secondary"
              size="sm"
              :loading="importingProfile"
              :disabled="transferLocked"
              @click="emit('import-profile')"
            >
              <span class="profile-btn">
                <ToolIcon name="link" :size="14" />
                {{ $t('profilePanel.importShareCode') }}
              </span>
            </VxButton>
          </div>
        </div>

        <div class="profile-transfer__row">
          <div class="profile-transfer__text">
            <div class="profile-transfer__title">{{ $t('profilePanel.offlineTitle') }}</div>
            <p class="profile-transfer__desc">
              {{ $t('ui.bundleTheProfileInstallationRulesAndOfflineFilesIntoOne') }}
            </p>
          </div>
          <div class="profile-transfer__actions">
            <VxButton
              variant="secondary"
              size="sm"
              :loading="exportingFile"
              :disabled="transferLocked"
              @click="emit('export-file')"
            >
              <span class="profile-btn">
                <ToolIcon name="upload" :size="14" />
                {{ $t('ui.exportFile') }}
              </span>
            </VxButton>
            <VxButton
              variant="secondary"
              size="sm"
              :loading="importingFile"
              :disabled="transferLocked"
              @click="emit('import-file')"
            >
              <span class="profile-btn">
                <ToolIcon name="download" :size="14" />
                {{ $t('ui.importFromFile') }}
              </span>
            </VxButton>
          </div>
        </div>
      </div>
    </section>

    <UserLogin v-if="showTransferActions" ref="userLoginRef" />
  </div>
</template>

<style scoped lang="scss">
.profile-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  font-size: var(--font-size-sm);
  line-height: var(--line-height-base);
  color: var(--color-text);
}

.profile-panel__section {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.profile-panel__section + .profile-panel__section {
  padding-top: var(--space-1);
}

.profile-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: var(--control-height-sm);
}

.profile-panel__heading {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.profile-panel__label {
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-secondary);
}

.profile-panel__count {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.profile-panel__hint {
  margin: 0;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.profile-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

// ─── 列表 ───
.profile-list {
  overflow: hidden;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.profile-list__empty {
  padding: var(--space-6) var(--space-4);
  font-size: var(--font-size-sm);
  color: var(--color-text-muted);
  text-align: center;
}

.profile-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 52px;
  padding: 0 var(--space-2) 0 var(--space-3);
  box-sizing: border-box;

  & + & {
    border-top: 1px solid var(--color-surface-strong);
  }

  &.is-active {
    background: var(--color-accent-tint);
  }

  &.is-create {
    padding: 10px var(--space-3);
    background: var(--color-surface-soft);
  }
}

.profile-row__radio {
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  box-sizing: border-box;
  background: var(--color-surface);
  border: 1.5px solid var(--color-border-strong);
  border-radius: 50%;

  .profile-row.is-active & {
    border-color: var(--color-accent);
    box-shadow: inset 0 0 0 2.5px var(--color-surface);
    background: var(--color-accent);
  }

  &.is-dashed {
    background: transparent;
    border-style: dashed;
  }
}

.profile-row__main {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.profile-row__name {
  overflow: hidden;
  font-size: var(--font-size-md);
  font-weight: var(--font-weight-medium);
  color: var(--color-text);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.profile-row__tag {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 6px;
  font-size: var(--font-size-xs);
  color: var(--color-text-tertiary);
  background: var(--color-surface-soft);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-xs);
}

.profile-row__edit {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
}

.profile-row__actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 2px;
  transition: opacity var(--duration-fast) var(--ease-standard);

  &.is-dimmed {
    opacity: 0.45;
  }
}

.profile-row__status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding-right: var(--space-2);
  font-weight: var(--font-weight-medium);
  color: var(--color-accent-active);
  white-space: nowrap;
}

.profile-spinner {
  width: 12px;
  height: 12px;
  border: 2px solid var(--color-accent-soft);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: profile-spin 700ms linear infinite;
}

.profile-icon-btn {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: var(--control-height-sm);
  height: var(--control-height-sm);
  padding: 0;
  color: var(--color-text-tertiary);
  background: transparent;
  border: 0;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease-standard),
    color var(--duration-fast) var(--ease-standard);

  &:hover:not(:disabled) {
    color: var(--color-text);
    background: var(--color-surface-hover);
  }

  &.is-confirm {
    color: var(--color-accent-active);
  }

  &.is-danger:hover:not(:disabled) {
    color: var(--color-danger-strong);
    background: var(--color-danger-soft);
  }

  &:focus-visible {
    outline: 2px solid var(--color-focus-outline);
    outline-offset: 1px;
  }

  &:disabled {
    color: var(--color-text-subtle);
    cursor: not-allowed;
  }
}

.profile-icon-spacer {
  flex: 0 0 auto;
  width: var(--control-height-sm);
  height: var(--control-height-sm);
}

.profile-input {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  height: var(--control-height-sm);
  padding: 0 10px;
  box-sizing: border-box;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  transition:
    border-color var(--duration-fast) var(--ease-standard),
    box-shadow var(--duration-fast) var(--ease-standard);

  &:focus-within {
    border-color: var(--color-accent);
    box-shadow: var(--focus-ring);
  }

  input {
    flex: 1 1 auto;
    min-width: 0;
    padding: 0;
    font: inherit;
    font-size: var(--font-size-md);
    color: var(--color-text);
    background: transparent;
    border: 0;
    outline: 0;

    &::placeholder {
      color: var(--color-text-muted);
    }
  }
}

.profile-input__count {
  flex: 0 0 auto;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

// ─── 分享与导入 ───
.profile-transfer {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.profile-transfer__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3) var(--space-4);
  padding: 14px var(--space-4);

  & + & {
    border-top: 1px solid var(--color-surface-strong);
  }
}

.profile-transfer__text {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.profile-transfer__title {
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text);
}

.profile-transfer__desc {
  margin: 0;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.profile-transfer__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.profile-link {
  padding: 0 0 0 var(--space-1);
  font: inherit;
  font-weight: var(--font-weight-semibold);
  color: var(--color-accent-active);
  text-decoration: underline;
  text-underline-offset: 2px;
  background: transparent;
  border: 0;
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--color-focus-outline);
    outline-offset: 2px;
    border-radius: var(--radius-xs);
  }
}

@keyframes profile-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .profile-spinner {
    animation-duration: 2s;
  }
}
</style>
