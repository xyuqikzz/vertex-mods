<script setup>
import { mcpRequest, openMcpApprovals } from '@renderer/component/mcp/mcp-state.js'
import McpOperationReceipt from './McpOperationReceipt.vue'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { VxModal, VxSegmented } from '@renderer/component/vertex-ui'
import { ToolIcon } from '@renderer/component/tool-page'
import {
  copyText,
  formatClock,
  formatDateTime,
  groupActivity,
  logResult
} from '@renderer/component/mcp/mcp-view.js'

// 近期活动：按会话分组的调用记录，写入操作附带审批与执行结果。
const props = defineProps({
  snapshot: { type: Object, required: true }
})
const { t, locale } = useI18n()
const expanded = ref(new Set())
const showAll = ref(false)
const clientFilter = ref('')
const resultFilter = ref('all')
const copiedId = ref('')

const clients = computed(() => props.snapshot.clients || [])
const gameName = (id) =>
  (props.snapshot.games || []).find((game) => game.id === id)?.name || t('mcp.activity.noGame')
const clientName = (id) => clients.value.find((client) => client.id === id)?.name || 'MCP'
const filteredLogs = computed(() =>
  (props.snapshot.logs || []).filter(
    (log) =>
      (!clientFilter.value || log.principalId === clientFilter.value) &&
      (resultFilter.value === 'all' || logResult(log) !== 'ok')
  )
)
const groups = computed(() =>
  groupActivity(props.snapshot.logs || [], props.snapshot.operations || [], 5)
)
const allGroups = computed(() =>
  groupActivity(filteredLogs.value, props.snapshot.operations || [], 200)
)
const clientOptions = computed(() => [
  { value: '', label: t('mcp.activity.all') },
  ...clients.value
    .filter((client) => !client.revoked)
    .map((client) => ({ value: client.id, label: client.name }))
])
const resultOptions = computed(() => [
  { value: 'all', label: t('mcp.activity.all') },
  { value: 'failed', label: t('mcp.activity.onlyFailed') }
])

function isOpen(group, position) {
  return expanded.value.has(group.key) || (position === 0 && !expanded.value.has(`-${group.key}`))
}

function toggle(group, position) {
  const next = new Set(expanded.value)
  if (isOpen(group, position)) {
    next.delete(group.key)
    if (position === 0) next.add(`-${group.key}`)
  } else {
    next.add(group.key)
    next.delete(`-${group.key}`)
  }
  expanded.value = next
}

const restoreBusy = ref(''),
  restoreError = ref('')
async function requestRestore(id) {
  if (restoreBusy.value) return
  restoreBusy.value = id
  restoreError.value = ''
  try {
    const r = await mcpRequest({ action: 'requestProfileRestore', id })
    await openMcpApprovals(r.operationId)
  } catch (e) {
    restoreError.value = e.code
  } finally {
    restoreBusy.value = ''
  }
}
function entryStatus(entry) {
  const op = entry.operation
  if (
    op &&
    [
      'install_submit',
      'rule_submit',
      'install_control',
      'archive_request',
      'mod_set_enabled',
      'mod_reorder',
      'profile_switch',
      'profile_restore'
    ].includes(op.kind)
  ) {
    const label = op.stage ? t(`mcp.stage.${op.stage}`) : t(`mcp.state.${op.status}`)
    const tone = ['failed_operation', 'interrupted'].includes(op.status)
      ? 'is-danger'
      : ['rejected', 'expired'].includes(op.status)
        ? ''
        : op.status === 'succeeded'
          ? 'is-success'
          : 'is-progress'
    return { label, tone }
  }
  const result = logResult(entry)
  if (result === 'ok') return { label: t('mcp.result.ok'), tone: 'is-success' }
  return {
    label: t(`mcp.result.${result}`),
    tone: result === 'denied' ? 'is-warning' : 'is-danger'
  }
}

// 组时间：今天的只写时刻（“今天 22:42–22:50”），更早的写日期；起止相同只写一次。
function groupTime(group) {
  const start = new Date(group.start)
  const sameDay = start.toDateString() === new Date().toDateString()
  if (!sameDay) return formatDateTime(group.start, locale.value)
  const from = formatClock(group.start, locale.value)
  const to = formatClock(group.end, locale.value)
  return t('mcp.activity.today', { time: from === to ? from : `${from}–${to}` })
}

function errorText(entry) {
  return entry.code ? t(`mcp.errors.${entry.code}`) : ''
}

function openAll() {
  showAll.value = true
}

defineExpose({ openAll })

async function copyId(id) {
  if (!(await copyText(id))) return
  copiedId.value = id
  setTimeout(() => {
    if (copiedId.value === id) copiedId.value = ''
  }, 1500)
}
</script>

<template>
  <div class="mcp-activity">
    <p v-if="!groups.length" class="mcp-activity__empty">{{ t('mcp.activity.empty') }}</p>
    <template v-for="(group, position) in groups" :key="group.key">
      <div class="mcp-activity__group">
        <button
          type="button"
          class="mcp-activity__head"
          :aria-expanded="isOpen(group, position)"
          @click="toggle(group, position)"
        >
          <ToolIcon
            name="chevron-right"
            :size="13"
            class="mcp-activity__chevron"
            :class="{ 'is-open': isOpen(group, position) }"
          />
          <span class="mcp-activity__title">
            <strong>{{ clientName(group.principalId) }}</strong>
            <span class="mcp-activity__game">· {{ gameName(group.gameId) }}</span>
          </span>
          <span class="mcp-activity__time">
            {{ groupTime(group) }} ·
            {{ t('mcp.activity.calls', { count: group.entries.length }, group.entries.length) }}
          </span>
          <span v-if="group.failed" class="mcp-activity__result is-danger">
            {{ t('mcp.activity.failedCount', { count: group.failed }) }}
          </span>
        </button>
        <ul v-if="isOpen(group, position)" class="mcp-activity__entries">
          <li v-for="entry in group.entries" :key="entry.requestId + entry.at">
            <time>{{ formatClock(entry.at, locale) }}</time>
            <span class="mcp-activity__name">
              {{ t(`mcp.toolNames.${entry.tool}`)
              }}<span v-if="entry.detail" class="mcp-activity__detail">{{ entry.detail }}</span>
              <template v-if="entry.operation?.name"> · {{ entry.operation.name }}</template>
              <small v-if="errorText(entry)">{{ errorText(entry) }}</small>
              <McpOperationReceipt
                :operation="entry.operation"
                :restore-busy="restoreBusy"
                :restore-error="restoreError"
                @restore="requestRestore"
              />
            </span>
            <span class="tool-status" :class="entryStatus(entry).tone">{{
              entryStatus(entry).label
            }}</span>
          </li>
        </ul>
      </div>
    </template>
  </div>

  <VxModal v-model="showAll" :title="t('mcp.activity.allTitle')" :width="760">
    <div class="mcp-activity__filters">
      <VxSegmented v-model="resultFilter" :options="resultOptions" />
      <VxSegmented
        v-if="clientOptions.length > 2"
        v-model="clientFilter"
        :options="clientOptions"
      />
    </div>
    <p v-if="!allGroups.length" class="mcp-activity__empty">{{ t('mcp.activity.empty') }}</p>
    <div v-for="group in allGroups" :key="group.key" class="mcp-activity__group">
      <div class="mcp-activity__head is-static">
        <span class="mcp-activity__title"
          >{{ clientName(group.principalId) }} · {{ gameName(group.gameId) }}</span
        >
        <span class="mcp-activity__time">{{ formatDateTime(group.start, locale) }}</span>
      </div>
      <ul class="mcp-activity__entries">
        <li v-for="entry in group.entries" :key="entry.requestId + entry.at">
          <time>{{ formatClock(entry.at, locale) }}</time>
          <span class="mcp-activity__name">
            {{ t(`mcp.toolNames.${entry.tool}`)
            }}<span v-if="entry.detail" class="mcp-activity__detail">{{ entry.detail }}</span>
            <small v-if="errorText(entry)">{{ errorText(entry) }}</small>
            <McpOperationReceipt
              :operation="entry.operation"
              :restore-busy="restoreBusy"
              :restore-error="restoreError"
              @restore="requestRestore"
            />
          </span>
          <span class="tool-status" :class="entryStatus(entry).tone">{{
            entryStatus(entry).label
          }}</span>
          <button
            v-if="logResult(entry) !== 'ok' && entry.requestId"
            type="button"
            class="mcp-activity__copy"
            :aria-label="t('mcp.activity.copyId')"
            :title="entry.requestId"
            @click="copyId(entry.requestId)"
          >
            <ToolIcon :name="copiedId === entry.requestId ? 'check' : 'copy'" :size="13" />
          </button>
        </li>
      </ul>
    </div>
  </VxModal>
</template>

<style scoped lang="scss">
.mcp-activity__empty {
  margin: 0;
  padding: var(--space-5);
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
  text-align: center;
}

.mcp-activity__group + .mcp-activity__group {
  border-top: 1px solid var(--color-surface-strong);
}

.mcp-activity__head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: var(--space-3) var(--space-5) var(--space-3) var(--space-4);
  color: var(--color-text);
  font: inherit;
  text-align: left;
  background: transparent;
  border: 0;
  cursor: pointer;

  &:hover:not(.is-static) {
    background: var(--color-surface-soft);
  }

  &:focus-visible {
    outline: 2px solid var(--color-accent);
    outline-offset: -2px;
  }

  &.is-static {
    padding: var(--space-3) 0 var(--space-1);
    cursor: default;
  }
}

.mcp-activity__title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.mcp-activity__game {
  margin-left: 4px;
  color: var(--color-text-muted);
  font-weight: var(--font-weight-regular);
}

.mcp-activity__chevron {
  color: var(--color-text-muted);
  transition: transform var(--duration-fast) var(--ease-standard);

  &.is-open {
    transform: rotate(90deg);
  }
}

.mcp-activity__time {
  flex: 0 0 auto;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  font-variant-numeric: tabular-nums;
}

.mcp-activity__result {
  flex: 0 0 auto;
  font-size: var(--font-size-xs);

  &.is-danger {
    color: var(--color-danger-strong);
  }
}

@media (prefers-reduced-motion: reduce) {
  .mcp-activity__chevron {
    transition: none;
  }
}

.mcp-activity__entries {
  margin: 0;
  padding: 0 var(--space-5) var(--space-3) 37px;
  list-style: none;

  li {
    display: flex;
    align-items: flex-start;
    gap: var(--space-3);
    padding: 5px 0;
    font-size: 12.5px;
    line-height: 1.55;
  }

  time {
    flex: 0 0 auto;
    min-width: 42px;
    white-space: nowrap;
    color: var(--color-text-muted);
    font-variant-numeric: tabular-nums;
  }

  .tool-status {
    margin-left: auto;
  }
}

.mcp-activity__name {
  min-width: 0;
  color: var(--color-text-secondary);
  overflow-wrap: anywhere;

  small {
    display: block;
    color: var(--color-danger-strong);
    font-size: 12px;
  }
}

.mcp-activity__detail {
  margin-left: 6px;
  padding: 0 5px;
  color: var(--color-text);
  font-family: var(--font-family-mono);
  font-size: 11.5px;
  background: var(--color-surface-hover);
  border-radius: var(--radius-sm);
}

.mcp-activity__copy {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  color: var(--color-text-muted);
  background: transparent;
  border: 0;
  border-radius: var(--radius-sm);
  cursor: pointer;

  &:hover {
    color: var(--color-text);
    background: var(--color-surface-hover);
  }

  &:focus-visible {
    outline: 2px solid var(--color-accent);
  }
}

.mcp-activity__filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
}

:deep(.base-dialog-body) .mcp-activity__entries {
  padding: 0 0 var(--space-3) 0;
}
</style>
