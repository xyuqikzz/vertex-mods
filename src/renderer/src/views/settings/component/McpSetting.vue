<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { VxButton, VxConfirmModal, VxInput, VxSwitch } from '@renderer/component/vertex-ui'
import { ToolIcon, ToolIconButton, ToolNotice } from '@renderer/component/tool-page'
import {
  mcpRequest,
  mcpState,
  openMcpApprovals,
  refreshMcpState,
  startMcpState
} from '@renderer/component/mcp/mcp-state.js'
import {
  copyText,
  formatCountdown,
  formatRelative,
  initials,
  isOnline
} from '@renderer/component/mcp/mcp-view.js'
import SettingGroup from './SettingGroup.vue'
import SettingRow from './SettingRow.vue'
import McpConnectWizard from './mcp/McpConnectWizard.vue'
import McpActivity from './mcp/McpActivity.vue'

// 设置 › 智能体接入（MCP）。功能规格见《外部智能体 MCP 功能与 UI 重设计方案》（2026-11-01），
// 版式见《智能体接入页排版与命名优化》（2026-11-05）。
const { t, locale } = useI18n()
const busy = ref(false)
const errorCode = ref('')
const port = ref('')
const portError = ref('')
const wizardOpen = ref(false)
const wizardMode = ref('create')
const wizardConnection = ref(null)
const revokeTarget = ref(null)
const endConfirm = ref(false)
const copiedAddress = ref(false)
const advancedOpen = ref(false)
const menuFor = ref('')
const activityRef = ref(null)
const portRef = ref(null)
const now = ref(Date.now())
let clock = null

const snapshot = computed(() => mcpState.snapshot)
const service = computed(() => snapshot.value?.service || {})
const config = computed(() => snapshot.value?.config || { enabled: false, port: 38477 })
const serviceStatus = computed(() => service.value.status || 'stopped')
const running = computed(() => serviceStatus.value === 'running')
const clients = computed(() => (snapshot.value?.clients || []).filter((client) => !client.revoked))
const pending = computed(() => snapshot.value?.pending || [])
const hasActivity = computed(
  () => clients.value.length > 0 || Boolean(snapshot.value?.logs?.length)
)
const serviceTone = computed(() =>
  running.value ? 'is-success' : serviceStatus.value === 'failed' ? 'is-danger' : ''
)
const portDirty = computed(() => String(config.value.port) !== String(port.value).trim())
const error = computed(() => (errorCode.value ? t(`mcp.errors.${errorCode.value}`) : ''))
const loadError = computed(() =>
  !snapshot.value && mcpState.errorCode
    ? t('mcp.page.loadFailed', { message: t(`mcp.errors.${mcpState.errorCode}`) })
    : ''
)

function clientById(id) {
  return snapshot.value?.clients?.find((client) => client.id === id)
}

function pendingTitle(op) {
  const preview = op.preview || {}
  const kind =
    op.kind === 'install_submit' ? (preview.followUp ? 'followup' : preview.mode) : op.kind
  return t(`mcp.approval.title.${kind}`, {
    client: clientById(op.principalId)?.name || 'MCP',
    game: preview.gameName || t('mcp.activity.noGame'),
    action:
      op.kind === 'install_control' ? t(`mcp.approval.control.${preview.action || 'pause'}`) : ''
  })
}

// 连接状态只用一个小圆点 + 文字：在线绿点，其余灰字。
function connectionStatus(client) {
  if (!running.value) return { label: t('mcp.connections.serviceOff'), tone: '' }
  if (isOnline(client, now.value)) return { label: t('mcp.connections.online'), tone: 'is-online' }
  if (client.lastUsed)
    return {
      label: t('mcp.connections.lastActive', {
        time: formatRelative(client.lastUsed, locale.value, now.value)
      }),
      tone: ''
    }
  return { label: t('mcp.connections.never'), tone: 'is-warning' }
}

function connectionSummary(client) {
  const capabilities = ['query', 'install', 'rules', 'manage']
    .filter((key) => key === 'query' || client.capabilities?.[key])
    .map((key) => t(`mcp.capabilities.${key}Short`))
    .join(t('mcp.connections.separator'))
  const games = client.allGames
    ? t('mcp.connections.allGames')
    : t('mcp.connections.someGames', { count: client.gameIds?.length || 0 })
  return `${capabilities} · ${games}`
}

function clientVersion(client) {
  return [client.lastClient?.name, client.lastClient?.version].filter(Boolean).join(' ')
}

async function run(action) {
  if (busy.value) return false
  busy.value = true
  errorCode.value = ''
  try {
    await action()
    await refreshMcpState()
    return true
  } catch (failure) {
    errorCode.value = failure.code || 'internal_error'
    return false
  } finally {
    busy.value = false
  }
}

function configure(patch) {
  return run(() =>
    mcpRequest({
      action: 'configure',
      config: { enabled: config.value.enabled, port: Number(config.value.port), ...patch }
    })
  )
}

function toggleService(enabled) {
  return configure({ enabled })
}

function applyPort() {
  const value = Number(String(port.value).trim())
  if (!Number.isInteger(value) || value < 1024 || value > 65535) {
    portError.value = t('mcp.advanced.portInvalid')
    return
  }
  portError.value = ''
  return configure({ port: value })
}

async function focusPort() {
  advancedOpen.value = true
  await nextTick()
  const input = portRef.value?.querySelector('input')
  input?.scrollIntoView({ block: 'center' })
  input?.focus()
}

async function copyAddress() {
  if (!(await copyText(service.value.address || ''))) return
  copiedAddress.value = true
  setTimeout(() => (copiedAddress.value = false), 1500)
}

function openWizard(mode, connection = null) {
  closeMenu()
  wizardMode.value = mode
  wizardConnection.value = connection
  wizardOpen.value = true
}

// ==================== 连接行「⋯」菜单 ====================
async function toggleMenu(client) {
  if (menuFor.value === client.id) return closeMenu(true)
  menuFor.value = client.id
  await nextTick()
  document.querySelector(`[data-mcp-menu="${client.id}"] [role="menuitem"]`)?.focus()
}

function closeMenu(restoreFocus = false) {
  const id = menuFor.value
  if (!id) return
  menuFor.value = ''
  if (restoreFocus) document.querySelector(`[data-mcp-trigger="${id}"]`)?.focus()
}

function askRevoke(client) {
  closeMenu()
  revokeTarget.value = client
}

function handleDocumentPointer(event) {
  if (!menuFor.value) return
  if (event.target.closest?.(`[data-mcp-menu="${menuFor.value}"], [data-mcp-trigger]`)) return
  closeMenu()
}

function handleMenuKeydown(event) {
  const items = Array.from(event.currentTarget.querySelectorAll('[role="menuitem"]'))
  const index = items.indexOf(document.activeElement)
  if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') event.preventDefault()
    closeMenu(event.key === 'Escape')
  } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault()
    const step = event.key === 'ArrowDown' ? 1 : -1
    items[(index + step + items.length) % items.length]?.focus()
  }
}

async function revoke() {
  const target = revokeTarget.value
  if (!target) return
  const ok = await run(() => mcpRequest({ action: 'revoke', id: target.id }))
  if (!ok) throw new Error(error.value)
}

async function endSessions() {
  const ok = await run(() => mcpRequest({ action: 'endSessions' }))
  if (!ok) throw new Error(error.value)
}

watch(
  () => config.value.port,
  (value) => {
    port.value = String(value || '')
  },
  { immediate: true }
)

onMounted(() => {
  startMcpState()
  void refreshMcpState()
  clock = setInterval(() => (now.value = Date.now()), 1000)
  document.addEventListener('pointerdown', handleDocumentPointer)
})

onBeforeUnmount(() => {
  clearInterval(clock)
  document.removeEventListener('pointerdown', handleDocumentPointer)
})
</script>

<template>
  <div class="mcp-settings">
    <Teleport defer to="#settings-page-actions">
      <VxButton variant="secondary" :disabled="!snapshot" @click="openWizard('create')">
        <ToolIcon name="plus" :size="14" />
        {{ t('mcp.page.connect') }}
      </VxButton>
    </Teleport>

    <ToolNotice v-if="loadError" tone="danger">
      {{ loadError }}
      <template #actions>
        <VxButton variant="secondary" size="sm" @click="refreshMcpState">{{
          t('mcp.page.retry')
        }}</VxButton>
      </template>
    </ToolNotice>
    <ToolNotice v-else-if="!snapshot" tone="progress">{{ t('mcp.page.loading') }}</ToolNotice>

    <template v-else>
      <ToolNotice v-if="error" tone="danger">{{ error }}</ToolNotice>

      <!-- 待批准：只在有请求时出现 -->
      <section v-if="pending.length" class="mcp-pending" aria-labelledby="mcp-pending-title">
        <h2 id="mcp-pending-title" class="mcp-pending__title">
          <ToolIcon name="clock" :size="15" />
          {{ t('mcp.approval.pendingTitle', { count: pending.length }) }}
        </h2>
        <ul class="mcp-pending__list">
          <li v-for="op in pending" :key="op.id">
            <span class="mcp-pending__name">{{ pendingTitle(op) }}</span>
            <span class="mcp-pending__time">{{
              t('mcp.approval.expiresIn', { time: formatCountdown(op.expiresAt - now) })
            }}</span>
            <VxButton variant="secondary" size="sm" @click="openMcpApprovals(op.id)">{{
              t('mcp.approval.review')
            }}</VxButton>
          </li>
        </ul>
      </section>

      <!-- 本机服务：状态、地址、开关合成一张卡 -->
      <section class="mcp-service setting-group__panel" :aria-label="t('mcp.service.title')">
        <span class="mcp-service__icon" :class="serviceTone" aria-hidden="true">
          <ToolIcon name="plug" :size="20" />
        </span>
        <div class="mcp-service__body">
          <div class="mcp-service__title">
            {{ t('mcp.service.title') }}
            <span class="tool-status" :class="serviceTone">{{
              t(`mcp.serviceState.${serviceStatus}`)
            }}</span>
          </div>
          <div v-if="service.errorCode" class="mcp-service__line">
            <span class="setting-inline-error" role="alert">{{
              t(`mcp.errors.${service.errorCode}`)
            }}</span>
            <button type="button" class="setting-link-button" @click="focusPort">
              {{ t('mcp.service.fixPort') }}
            </button>
          </div>
          <div v-else-if="running" class="mcp-service__line">
            <code class="mcp-service__address">{{ service.address }}</code>
            <ToolIconButton
              :icon="copiedAddress ? 'check' : 'copy'"
              :label="t('mcp.service.copyAddress')"
              size="sm"
              :class="{ 'is-copied': copiedAddress }"
              @click="copyAddress"
            />
            <span class="mcp-service__hint">· {{ t('mcp.service.runningHint') }}</span>
          </div>
          <div v-else class="mcp-service__line mcp-service__hint">
            {{ t('mcp.service.stoppedHint') }}
          </div>
        </div>
        <VxSwitch
          class="setting-switch"
          :model-value="config.enabled"
          :disabled="busy"
          :label="t('mcp.service.enable')"
          @update:model-value="toggleService"
        />
      </section>

      <SettingGroup
        :title="t('mcp.connections.title')"
        :meta="clients.length ? String(clients.length) : ''"
        :plain="!clients.length"
      >
        <div v-if="!clients.length" class="mcp-empty">
          <strong>{{ t('mcp.empty.title') }}</strong>
          <span>{{ t('mcp.empty.description') }}</span>
          <ul class="mcp-empty__examples">
            <li>{{ t('mcp.empty.example1') }}</li>
            <li>{{ t('mcp.empty.example2') }}</li>
            <li>{{ t('mcp.empty.example3') }}</li>
          </ul>
          <VxButton @click="openWizard('create')">{{ t('mcp.page.connect') }}</VxButton>
        </div>
        <div v-for="client in clients" :key="client.id" class="mcp-connection">
          <span class="mcp-connection__avatar" aria-hidden="true">{{ initials(client.name) }}</span>
          <div class="mcp-connection__body">
            <div class="mcp-connection__name">
              <strong>{{ client.name }}</strong>
              <span class="mcp-connection__status" :class="connectionStatus(client).tone">{{
                connectionStatus(client).label
              }}</span>
            </div>
            <div class="mcp-connection__meta">{{ connectionSummary(client) }}</div>
            <p v-if="client.permissionsMigrated" class="mcp-connection__notice">
              <ToolIcon name="warning" :size="13" /> {{ t('mcp.connections.migrated') }}
            </p>
            <button
              v-else-if="!client.lastUsed"
              type="button"
              class="setting-link-button"
              @click="openWizard('connect', client)"
            >
              {{ t('mcp.connections.showConnect') }}
            </button>
          </div>
          <div class="mcp-connection__actions">
            <VxButton
              variant="secondary"
              size="sm"
              :disabled="busy"
              @click="openWizard('edit', client)"
              >{{ t('mcp.connections.settings') }}</VxButton
            >
            <ToolIconButton
              icon="more"
              size="sm"
              :label="t('mcp.connections.more', { name: client.name })"
              :class="{ 'is-open': menuFor === client.id }"
              :disabled="busy"
              aria-haspopup="menu"
              :aria-expanded="menuFor === client.id"
              :data-mcp-trigger="client.id"
              @click="toggleMenu(client)"
            />
            <div
              v-if="menuFor === client.id"
              class="mcp-menu"
              role="menu"
              :aria-label="t('mcp.connections.more', { name: client.name })"
              :data-mcp-menu="client.id"
              @keydown="handleMenuKeydown"
            >
              <button
                type="button"
                role="menuitem"
                class="mcp-menu__item"
                @click="openWizard('connect', client)"
              >
                {{ t('mcp.connections.showConnect') }}
              </button>
              <div v-if="clientVersion(client)" class="mcp-menu__info">
                {{ t('mcp.connections.client', { client: clientVersion(client) }) }}
              </div>
              <div class="mcp-menu__divider" role="separator"></div>
              <button
                type="button"
                role="menuitem"
                class="mcp-menu__item is-danger"
                @click="askRevoke(client)"
              >
                {{ t('mcp.connections.revoke') }}
              </button>
            </div>
          </div>
        </div>
      </SettingGroup>

      <SettingGroup v-if="hasActivity" :title="t('mcp.activity.title')">
        <template #actions>
          <button
            v-if="snapshot.logs?.length"
            type="button"
            class="setting-link-button"
            @click="activityRef?.openAll()"
          >
            {{ t('mcp.activity.showAll') }}
          </button>
        </template>
        <McpActivity ref="activityRef" :snapshot="snapshot" />
      </SettingGroup>

      <!-- 高级：默认收起 -->
      <section class="mcp-advanced setting-group__panel" :aria-label="t('mcp.advanced.title')">
        <button
          type="button"
          class="mcp-advanced__toggle"
          :aria-expanded="advancedOpen"
          aria-controls="mcp-advanced-body"
          @click="advancedOpen = !advancedOpen"
        >
          <span class="mcp-advanced__title">{{ t('mcp.advanced.title') }}</span>
          <span class="mcp-advanced__summary">{{
            t('mcp.advanced.summary', { port: config.port })
          }}</span>
          <ToolIcon
            name="chevron-right"
            :size="14"
            class="mcp-advanced__chevron"
            :class="{ 'is-open': advancedOpen }"
          />
        </button>
        <div v-show="advancedOpen" id="mcp-advanced-body" class="mcp-advanced__body">
          <SettingRow :label="t('mcp.advanced.port')" :description="t('mcp.advanced.portHint')">
            <div ref="portRef" class="mcp-advanced__port">
              <VxInput
                v-model="port"
                type="number"
                :label="t('mcp.advanced.port')"
                :error="portError"
                :disabled="busy"
              />
            </div>
            <VxButton v-if="portDirty" variant="secondary" :loading="busy" @click="applyPort">{{
              t('mcp.advanced.apply')
            }}</VxButton>
          </SettingRow>
          <SettingRow
            :label="t('mcp.advanced.endSessions')"
            :description="t('mcp.advanced.endSessionsHint')"
          >
            <VxButton
              variant="secondary"
              class="setting-danger-button"
              :disabled="busy || !running"
              @click="endConfirm = true"
              >{{ t('mcp.advanced.endSessionsAction') }}</VxButton
            >
          </SettingRow>
        </div>
      </section>
    </template>

    <McpConnectWizard v-model="wizardOpen" :mode="wizardMode" :connection="wizardConnection" />
    <VxConfirmModal
      :model-value="Boolean(revokeTarget)"
      :title="t('mcp.connections.revokeTitle', { name: revokeTarget?.name || '' })"
      :description="t('mcp.connections.revokeHint')"
      :confirm-text="t('mcp.connections.revokeConfirm')"
      danger
      :confirm-action="revoke"
      @update:model-value="(value) => !value && (revokeTarget = null)"
    />
    <VxConfirmModal
      v-model="endConfirm"
      :title="t('mcp.advanced.endTitle')"
      :description="t('mcp.advanced.endHint')"
      :confirm-text="t('mcp.advanced.endConfirm')"
      danger
      :confirm-action="endSessions"
    />
  </div>
</template>

<style scoped lang="scss">
.mcp-settings {
  display: flex;
  flex-direction: column;
  gap: 28px;
  min-width: 0;

  // 组间距由这里的 gap 统一控制，不再叠加 settings.scss 里的 margin-top。
  &.mcp-settings > :deep(.setting-group),
  &.mcp-settings > .tool-notice {
    margin-top: 0;
  }
}

// ==================== 待批准 ====================
.mcp-pending {
  overflow: hidden;
  background: color-mix(in srgb, var(--color-warning-soft) 40%, var(--color-white));
  border: 1px solid color-mix(in srgb, var(--color-warning) 35%, var(--color-white));
  border-radius: 10px;
}

.mcp-pending__title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  padding: var(--space-3) var(--space-4);
  color: var(--color-warning-strong);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
}

.mcp-pending__list {
  margin: 0;
  padding: 0;
  list-style: none;

  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-3);
    padding: 10px var(--space-4);
    border-top: 1px solid color-mix(in srgb, var(--color-warning) 18%, var(--color-white));
  }
}

.mcp-pending__name {
  flex: 1 1 260px;
  min-width: 0;
  color: var(--color-text);
  font-size: var(--font-size-sm);
}

.mcp-pending__time {
  color: var(--color-warning-strong);
  font-size: var(--font-size-xs);
  font-variant-numeric: tabular-nums;
}

// ==================== 本机服务 ====================
.mcp-service {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: var(--space-4) var(--space-5);
}

.mcp-service__icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 40px;
  height: 40px;
  color: var(--color-text-muted);
  background: var(--color-surface-hover);
  border-radius: 10px;

  &.is-success {
    color: var(--color-success-strong);
    background: var(--color-success-soft);
  }

  &.is-danger {
    color: var(--color-danger-strong);
    background: var(--color-danger-soft);
  }
}

.mcp-service__body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.mcp-service__title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--color-text);
  font-size: var(--font-size-md);
  font-weight: var(--font-weight-semibold);
}

.mcp-service__line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  min-width: 0;
  font-size: 12.5px;
}

.mcp-service__address {
  padding: 2px 6px;
  overflow: hidden;
  color: var(--color-text);
  font-family: var(--font-family-mono);
  font-size: 12px;
  white-space: nowrap;
  text-overflow: ellipsis;
  background: var(--color-surface-soft);
  border: 1px solid var(--color-surface-strong);
  border-radius: var(--radius-xs);
}

.mcp-service__hint {
  color: var(--color-text-muted);
  font-size: 12.5px;
}

.mcp-service .is-copied {
  color: var(--color-success-strong);
}

// ==================== 连接 ====================
.mcp-connection {
  position: relative;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px var(--space-4) 14px var(--space-5);

  & + .mcp-connection {
    border-top: 1px solid var(--color-surface-strong);
  }
}

.mcp-connection__avatar {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 36px;
  height: 36px;
  color: var(--color-accent-strong);
  font-size: 13px;
  font-weight: var(--font-weight-bold);
  background: var(--color-accent-soft);
  border-radius: var(--radius-md);
}

.mcp-connection__body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  min-width: 0;
}

.mcp-connection__name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;

  strong {
    color: var(--color-text);
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-semibold);
    overflow-wrap: anywhere;
  }
}

.mcp-connection__status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);

  &.is-online {
    color: var(--color-success-strong);

    &::before {
      width: 6px;
      height: 6px;
      background: var(--color-success);
      border-radius: 50%;
      content: '';
    }
  }

  &.is-warning {
    color: color-mix(in srgb, var(--color-warning) 50%, var(--color-black));
  }
}

.mcp-connection__meta {
  color: var(--color-text-muted);
  font-size: 12.5px;
}

.mcp-connection__notice {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  color: color-mix(in srgb, var(--color-warning) 50%, var(--color-black));
  font-size: 12.5px;
}

.mcp-connection__actions {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;

  .is-open {
    color: var(--color-text);
    background: var(--color-surface-hover);
  }
}

.mcp-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: var(--z-index-dropdown);
  display: flex;
  flex-direction: column;
  min-width: 200px;
  padding: 4px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-lg);
}

.mcp-menu__item {
  height: 32px;
  padding: 0 10px;
  color: var(--color-text);
  font: inherit;
  font-size: var(--font-size-sm);
  text-align: left;
  white-space: nowrap;
  background: transparent;
  border: 0;
  border-radius: var(--radius-sm);
  cursor: pointer;

  &:hover,
  &:focus-visible {
    background: var(--color-surface-hover);
    outline: none;
  }

  &.is-danger {
    color: var(--color-danger-strong);

    &:hover,
    &:focus-visible {
      background: var(--color-danger-soft);
    }
  }
}

.mcp-menu__info {
  padding: 4px 10px 6px;
  color: var(--color-text-muted);
  font-size: 11.5px;
  overflow-wrap: anywhere;
}

.mcp-menu__divider {
  height: 1px;
  margin: 2px 0;
  background: var(--color-surface-strong);
}

// ==================== 空状态 ====================
.mcp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding: 28px var(--space-6);
  text-align: center;
  background: var(--color-surface-soft);
  border: 1px dashed var(--color-border);
  border-radius: 10px;

  > strong {
    color: var(--color-text);
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-semibold);
  }

  > span {
    color: var(--color-text-secondary);
    font-size: var(--font-size-sm);
  }
}

.mcp-empty__examples {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-2);
  margin: 0 0 var(--space-1);
  padding: 0;
  list-style: none;

  li {
    padding: 6px 12px;
    color: var(--color-text);
    font-size: 12.5px;
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-pill);
  }
}

// ==================== 高级 ====================
.mcp-advanced {
  overflow: hidden;
}

.mcp-advanced__toggle {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 14px var(--space-5);
  color: var(--color-text);
  font: inherit;
  text-align: left;
  background: transparent;
  border: 0;
  cursor: pointer;

  &:hover {
    background: var(--color-surface-soft);
  }

  &:focus-visible {
    outline: 2px solid var(--color-accent);
    outline-offset: -2px;
  }
}

.mcp-advanced__title {
  font-size: var(--font-size-md);
  font-weight: var(--font-weight-medium);
}

.mcp-advanced__summary {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--color-text-muted);
  font-size: 12.5px;
}

.mcp-advanced__chevron {
  color: var(--color-text-muted);
  transform: rotate(90deg);
  transition: transform var(--duration-fast) var(--ease-standard);

  &.is-open {
    transform: rotate(-90deg);
  }
}

.mcp-advanced__body {
  border-top: 1px solid var(--color-surface-strong);
}

.mcp-advanced__port {
  width: 120px;

  :deep(.vx-field__label) {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .mcp-advanced__chevron {
    transition: none;
  }
}
</style>
