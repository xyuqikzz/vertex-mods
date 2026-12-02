<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { VxButton, VxModal } from '@renderer/component/vertex-ui'
import { ToolIcon, ToolNotice } from '@renderer/component/tool-page'
import McpRuleDiff from './McpRuleDiff.vue'
import { mcpRequest, mcpState, refreshMcpState } from './mcp-state.js'
import { formatCountdown, initials, sourceLabel } from './mcp-view.js'

// 全局审批：外部智能体发起的写入都在这里由用户批准。挂在主窗口，任何页面都能弹出。
const { t } = useI18n()
const router = useRouter()
const UNLOCK_DELAY = 1000
const ADVANCE_DELAY = 1400

const queue = ref([])
const index = ref(0)
const busy = ref(false)
const showFiles = ref(false)
const now = ref(Date.now())
const unlockedAt = ref(0)
let clock = null
let advanceTimer = null
const seen = new Set()

const pending = computed(() => mcpState.snapshot?.pending || [])
const pendingCount = computed(() => pending.value.length)
const current = computed(() => queue.value[index.value] || null)
const item = computed(() => current.value?.item || null)
const preview = computed(() => item.value?.preview || {})
const clientName = computed(
  () => mcpState.snapshot?.clients?.find((c) => c.id === item.value?.principalId)?.name || 'MCP'
)
const gameName = computed(() => preview.value.gameName || t('mcp.activity.noGame'))
const kindKey = computed(() => {
  const kind = item.value?.kind
  if (kind === 'install_submit') return preview.value.followUp ? 'followup' : preview.value.mode
  return kind
})
const title = computed(() =>
  item.value
    ? t(`mcp.approval.title.${kindKey.value}`, {
        client: clientName.value,
        game: gameName.value,
        action:
          item.value.kind === 'install_control'
            ? t(`mcp.approval.control.${preview.value.action || 'pause'}`)
            : ''
      })
    : ''
)
const remaining = computed(() => (item.value ? item.value.expiresAt - now.value : 0))
const expired = computed(
  () => current.value?.outcome === 'expired' || (!current.value?.outcome && remaining.value <= 0)
)
const settled = computed(() => Boolean(current.value?.outcome) || expired.value)
const subtitle = computed(() => {
  if (!item.value) return ''
  const parts = []
  if (!settled.value)
    parts.push(t('mcp.approval.expiresIn', { time: formatCountdown(remaining.value) }))
  if (queue.value.length > 1)
    parts.push(t('mcp.approval.pager', { index: index.value + 1, total: queue.value.length }))
  return parts.join(' · ')
})
const locked = computed(() => now.value < unlockedAt.value)
const changes = computed(() => preview.value.changes || {})
const fileLabel = computed(() => preview.value.archiveName || t('mcp.approval.modFile'))
const shortTarget = computed(() => {
  const parts = String(preview.value.targetRoot || '')
    .split(/[\\/]+/)
    .filter(Boolean)
  return parts.length > 3 ? `…\\${parts.slice(-3).join('\\')}` : parts.join('\\')
})
const notes = (list) =>
  (Array.isArray(list) ? list : [])
    .map((entry) =>
      typeof entry === 'string'
        ? entry
        : String(entry?.message || entry?.label || entry?.text || entry?.code || '')
    )
    .filter(Boolean)
    .slice(0, 6)
const warnings = computed(() => notes(preview.value.warnings))
const risks = computed(() => notes(preview.value.risks))
const approveText = computed(() => {
  if (item.value?.kind === 'rule_submit') return t('mcp.approval.saveRule')
  if (
    [
      'install_control',
      'mod_set_enabled',
      'mod_reorder',
      'profile_switch',
      'profile_restore'
    ].includes(item.value?.kind)
  )
    return t('mcp.approval.approve')
  if (kindKey.value === 'download_install') return t('mcp.approval.approveDownload')
  return t('mcp.approval.approveInstall')
})
const outcomeText = computed(() => {
  const outcome = current.value?.outcome
  if (outcome === 'approved') return t('mcp.approval.approved')
  if (outcome === 'chosen') return t('mcp.approval.chosen')
  if (outcome === 'rejected') return t('mcp.approval.rejected')
  return ''
})

function errorText(error) {
  const code = error?.code || 'internal_error'
  return t('mcp.approval.failed', { message: t(`mcp.errors.${code}`) })
}

function syncQueue() {
  const ids = new Set(pending.value.map((entry) => entry.id))
  const next = queue.value.map((entry) =>
    !entry.outcome && !ids.has(entry.item.id) ? { ...entry, outcome: 'expired' } : entry
  )
  for (const entry of pending.value) {
    const existing = next.find((queued) => queued.item.id === entry.id)
    if (existing) existing.item = entry
    else next.push({ item: entry, outcome: '', error: '' })
  }
  queue.value = next
  if (index.value >= queue.value.length) index.value = Math.max(0, queue.value.length - 1)
}

function focusItem(id) {
  const position = queue.value.findIndex((entry) => entry.item.id === id)
  if (position >= 0) index.value = position
}

function dropSettled() {
  const keep = current.value
  queue.value = queue.value.filter((entry) => !entry.outcome || entry === keep)
  index.value = Math.max(0, queue.value.indexOf(keep))
}

function goto(step) {
  clearTimeout(advanceTimer)
  const target = queue.value[index.value + step]
  if (!target) return
  index.value += step
  dropSettled()
}

function advance() {
  clearTimeout(advanceTimer)
  const done = current.value
  queue.value = queue.value.filter((entry) => entry !== done)
  if (!queue.value.length) {
    mcpState.approvalsOpen = false
    return
  }
  index.value = Math.min(index.value, queue.value.length - 1)
}

function close() {
  clearTimeout(advanceTimer)
  mcpState.approvalsOpen = false
  queue.value = queue.value.filter((entry) => !entry.outcome)
  index.value = 0
}

async function decide(accepted) {
  const entry = current.value
  if (!entry || busy.value || (accepted && locked.value)) return
  busy.value = true
  entry.error = ''
  try {
    if (accepted && entry.item.kind === 'archive_request') {
      const result = await mcpRequest({ action: 'pickArchive', id: entry.item.id })
      if (result.canceled) return
      entry.outcome = 'chosen'
    } else {
      await mcpRequest({ action: accepted ? 'approve' : 'reject', id: entry.item.id })
      entry.outcome = accepted ? 'approved' : 'rejected'
    }
    queue.value = [...queue.value]
    advanceTimer = setTimeout(advance, ADVANCE_DELAY)
    void refreshMcpState()
  } catch (error) {
    entry.error = errorText(error)
    queue.value = [...queue.value]
    void refreshMcpState()
  } finally {
    busy.value = false
  }
}

function openTasks() {
  close()
  router.push('/app/game/install-tasks')
}

function openActivity() {
  close()
  router.push({ path: '/app/settings', query: { section: 'mcp' } })
}

function onOpenChange(value) {
  if (!value) close()
}

watch(
  pending,
  (list) => {
    syncQueue()
    const fresh = list.filter((entry) => !seen.has(entry.id))
    for (const entry of list) seen.add(entry.id)
    // Vertex 在前台时直接弹出；在后台时只靠系统通知和标题栏提醒，不抢焦点。
    if (fresh.length && !mcpState.approvalsOpen && document.hasFocus()) {
      mcpState.focusId = fresh[0].id
      mcpState.approvalsOpen = true
    }
  },
  { immediate: true }
)

watch(
  () => [mcpState.approvalsOpen, mcpState.focusId],
  ([open, id]) => {
    if (!open) return
    syncQueue()
    if (!queue.value.length) {
      mcpState.approvalsOpen = false
      return
    }
    if (id) focusItem(id)
    mcpState.focusId = ''
  },
  { immediate: true }
)

watch(
  () => [mcpState.approvalsOpen, item.value?.id],
  ([open]) => {
    showFiles.value = false
    if (!open) return
    // 弹出后 1 秒内不能批准，防止用户正在打字时回车或误点。
    unlockedAt.value = Date.now() + UNLOCK_DELAY
    now.value = Date.now()
  },
  { immediate: true }
)

onMounted(() => {
  clock = setInterval(() => {
    if (mcpState.approvalsOpen || pendingCount.value) now.value = Date.now()
  }, 250)
})

onBeforeUnmount(() => {
  clearInterval(clock)
  clearTimeout(advanceTimer)
})
</script>

<template>
  <button
    v-if="pendingCount && !mcpState.approvalsOpen"
    type="button"
    class="mcp-approval-chip"
    :aria-label="t('mcp.approval.chipLabel', { count: pendingCount })"
    @click="mcpState.approvalsOpen = true"
  >
    <ToolIcon name="shield" :size="14" />
    {{ t('mcp.approval.chip', { count: pendingCount }) }}
  </button>

  <VxModal
    :model-value="mcpState.approvalsOpen && Boolean(item)"
    :title="title"
    :subtitle="subtitle"
    :width="640"
    panel-class="mcp-approval"
    @update:model-value="onOpenChange"
  >
    <template v-if="item">
      <div class="mcp-approval__client">
        <span class="mcp-approval__avatar" aria-hidden="true">{{ initials(clientName) }}</span>
        <span>{{ clientName }}</span>
        <span v-if="!settled && remaining < 60000" class="tool-status is-warning">
          {{ t('mcp.approval.expiresIn', { time: formatCountdown(remaining) }) }}
        </span>
      </div>

      <ToolNotice v-if="expired" tone="warning">{{ t('mcp.approval.expired') }}</ToolNotice>
      <ToolNotice v-else-if="current.error" tone="danger">{{ current.error }}</ToolNotice>
      <ToolNotice
        v-else-if="current.outcome"
        :tone="current.outcome === 'rejected' ? 'info' : 'progress'"
      >
        {{ outcomeText }}
      </ToolNotice>

      <section v-if="preview.configChanges?.length" class="mcp-approval__changes">
        <h4 class="mcp-approval__label">{{ t('mcp.approval.configFields', { count: preview.configChanges.length }) }}</h4>
        <ul>
          <li v-for="(change, changeIndex) in preview.configChanges" :key="changeIndex">
            {{ t('mcp.approval.fieldBase.' + change.base) }} / {{ change.path }} · {{ change.field }} · {{ t('mcp.approval.fieldAction.' + change.action) }}
            <template v-if="change.value !== undefined"> · {{ change.value === '[redacted]' ? t('mcp.approval.privateValue') : change.value }}</template>
          </li>
        </ul>
      </section>

      <!-- 安装 -->
      <template v-if="item.kind === 'install_submit'">
        <ToolNotice v-if="preview.followUp" tone="warning">
          {{ t('mcp.approval.followUpNotice') }}
        </ToolNotice>
        <section class="mcp-approval__mod">
          <strong>{{ preview.name || fileLabel }}</strong>
          <span>
            <template v-if="preview.version"
              >{{ t('mcp.approval.version', { version: preview.version }) }} ·
            </template>
            {{ sourceLabel(preview.source)
            }}<template v-if="preview.archiveName"> · {{ preview.archiveName }}</template>
          </span>
        </section>
        <section>
          <h4 class="mcp-approval__label">{{ t('mcp.approval.whatHappens') }}</h4>
          <ol class="mcp-approval__steps">
            <template v-if="kindKey === 'download_install'">
              <li>{{ t('mcp.approval.stepDownload', { file: fileLabel }) }}</li>
              <li>{{ t('mcp.approval.stepCheck') }}</li>
              <li>{{ t('mcp.approval.stepInstall', { target: shortTarget }) }}</li>
            </template>
            <li v-else :title="preview.targetRoot">
              {{
                t(
                  preview.origin === 'local'
                    ? 'mcp.approval.stepInstallLocal'
                    : preview.origin === 'download'
                      ? 'mcp.approval.stepInstallDownloaded'
                      : 'mcp.approval.stepInstall',
                  { file: fileLabel, target: shortTarget }
                )
              }}
            </li>
          </ol>
        </section>
        <section class="mcp-approval__changes">
          <h4 class="mcp-approval__label">{{ t('mcp.approval.changes') }}</h4>
          <span v-if="kindKey === 'download_install'" class="mcp-approval__muted">
            {{ t('mcp.approval.changesPending') }}
          </span>
          <template v-else>
            <span class="tool-tag">{{
              t('mcp.approval.added', { count: changes.addCount || 0 })
            }}</span>
            <span class="tool-tag" :class="{ 'is-warn': changes.overwriteCount }">
              {{ t('mcp.approval.overwritten', { count: changes.overwriteCount || 0 }) }}
            </span>
            <span v-if="changes.removeCount" class="tool-tag is-warn">
              {{ t('mcp.approval.removed', { count: changes.removeCount }) }}
            </span>
            <button
              v-if="preview.targets?.length"
              type="button"
              class="mcp-approval__link"
              :aria-expanded="showFiles"
              @click="showFiles = !showFiles"
            >
              {{ t(showFiles ? 'mcp.approval.hideFiles' : 'mcp.approval.showFiles') }}
            </button>
          </template>
        </section>
        <ul
          v-if="showFiles"
          class="mcp-approval__files vx-ui-scrollbar"
          :aria-label="t('mcp.approval.filesNote')"
        >
          <li v-for="target in preview.targets" :key="target">{{ target }}</li>
        </ul>
        <ToolNotice v-if="risks.length" tone="danger" :title="t('mcp.approval.risks')">
          <template #detail
            ><ul class="mcp-approval__notes">
              <li v-for="note in risks" :key="note">{{ note }}</li>
            </ul></template
          >
        </ToolNotice>
        <ToolNotice v-if="warnings.length" tone="warning" :title="t('mcp.approval.warnings')">
          <template #detail
            ><ul class="mcp-approval__notes">
              <li v-for="note in warnings" :key="note">{{ note }}</li>
            </ul></template
          >
        </ToolNotice>
        <p v-if="kindKey === 'download_install'" class="mcp-approval__hint">
          <ToolIcon name="info" :size="14" /> {{ t('mcp.approval.reaskNote') }}
        </p>
      </template>

      <!-- 任务控制 -->
      <template
        v-else-if="
          ['mod_set_enabled', 'mod_reorder', 'profile_switch', 'profile_restore'].includes(
            item.kind
          )
        "
      >
        <p>
          {{ t('mcp.management.profile', { profile: preview.profile }) }}
          <span v-if="preview.targetProfile">→ {{ preview.targetProfile }}</span>
        </p>
        <ul>
          <li v-for="mod in preview.mods" :key="mod.id">
            {{ mod.name }} (#{{ mod.id }}) · {{ mod.profile }} ·
            <template v-if="item.kind === 'mod_reorder'"
              >{{ mod.previousPriority }} → {{ mod.priority }}</template
            >
            <template v-else
              >{{ t(mod.before ? 'mcp.management.on' : 'mcp.management.off') }} →
              {{ t(mod.after ? 'mcp.management.on' : 'mcp.management.off') }}</template
            >
          </li>
        </ul>
        <p>{{ t('mcp.management.files', preview.changes) }}</p>
        <p v-if="preview.changes.paths.length < preview.changes.add + preview.changes.overwrite + preview.changes.remove + (preview.changes.adopt || 0)">
          {{ t('mcp.approval.shownFiles', { shown: preview.changes.paths.length,
            total: preview.changes.add + preview.changes.overwrite + preview.changes.remove + (preview.changes.adopt || 0) }) }}
        </p>
        <p v-if="preview.changes.adopt">{{ t('mcp.approval.adoptedFiles', { count: preview.changes.adopt }) }}</p>
        <details v-if="preview.changes.paths.length">
          <summary>{{ t('mcp.management.paths') }}</summary>
          <ul>
            <li v-for="(file, i) in preview.changes.paths" :key="i">
              {{ file.path }} ·
              {{ file.unmanaged ? t('mcp.management.existing') : file.before || '—' }} →
              {{ file.after || '—' }}<template v-if="file.intermediate"> · {{ t('mcp.approval.intermediateFile') }}</template>
            </li>
          </ul>
        </details>
        <p v-if="preview.changes.missingManifest.length">
          {{ t('mcp.management.missing', { count: preview.changes.missingManifest.length }) }}
        </p>
      </template>
      <template v-else-if="item.kind === 'install_control'">
        <section class="mcp-approval__mod">
          <strong>{{ t(`mcp.approval.control.${preview.action}`) }}</strong>
          <span>{{ gameName }}</span>
        </section>
        <p class="mcp-approval__hint">{{ t('mcp.approval.controlNote') }}</p>
      </template>

      <!-- 选择本地安装包 -->
      <template v-else-if="item.kind === 'archive_request'">
        <section class="mcp-approval__mod">
          <strong>{{ gameName }}</strong>
          <span>{{
            t(
              preview.purpose === 'rules'
                ? 'mcp.approval.purposeRules'
                : 'mcp.approval.purposeInstall'
            )
          }}</span>
        </section>
        <p class="mcp-approval__hint">
          <ToolIcon name="shield" :size="14" /> {{ t('mcp.approval.archiveHint') }}
        </p>
      </template>

      <!-- 安装规则 -->
      <template v-else-if="item.kind === 'rule_submit'">
        <section class="mcp-approval__mod">
          <strong>{{
            t('mcp.approval.rule.summary', {
              before: preview.currentCount,
              after: preview.proposedCount
            })
          }}</strong>
          <span>
            {{
              preview.currentOrigin === 'local'
                ? t('mcp.approval.rule.originLocal', { version: preview.currentVersion })
                : preview.currentOrigin === 'cloud'
                  ? t('mcp.approval.rule.originCloud', { version: preview.currentVersion })
                  : t('mcp.approval.rule.originNone')
            }}
            · <span class="tool-status is-success">{{ t('mcp.approval.rule.valid') }}</span>
          </span>
        </section>
        <McpRuleDiff :preview="preview" />
        <ToolNotice v-if="warnings.length" tone="warning" :title="t('mcp.approval.warnings')">
          <template #detail
            ><ul class="mcp-approval__notes">
              <li v-for="note in warnings" :key="note">{{ note }}</li>
            </ul></template
          >
        </ToolNotice>
        <p class="mcp-approval__hint">
          <ToolIcon name="info" :size="14" /> {{ t('mcp.approval.rule.saveNote') }}
        </p>
      </template>

      <section v-if="item.reason" class="mcp-approval__reason">
        <h4 class="mcp-approval__label">{{ t('mcp.approval.agentReason') }}</h4>
        <blockquote>{{ item.reason }}</blockquote>
      </section>
    </template>

    <template #footer>
      <div class="mcp-approval__footer">
        <div class="mcp-approval__pager">
          <template v-if="queue.length > 1">
            <VxButton
              variant="ghost"
              size="sm"
              :disabled="index === 0"
              :aria-label="t('mcp.approval.previous')"
              @click="goto(-1)"
              ><ToolIcon name="chevron-left" :size="14"
            /></VxButton>
            <VxButton
              variant="ghost"
              size="sm"
              :disabled="index >= queue.length - 1"
              :aria-label="t('mcp.approval.next')"
              @click="goto(1)"
              ><ToolIcon name="chevron-right" :size="14"
            /></VxButton>
          </template>
          <VxButton
            v-if="current?.outcome === 'approved' && item?.kind === 'install_submit'"
            variant="ghost"
            size="sm"
            @click="openTasks"
            >{{ t('mcp.approval.openTasks') }}</VxButton
          >
          <VxButton v-else-if="settled" variant="ghost" size="sm" @click="openActivity">{{
            t('mcp.approval.viewActivity')
          }}</VxButton>
        </div>
        <div class="mcp-approval__actions">
          <VxButton
            v-if="settled"
            variant="secondary"
            @click="queue.length > 1 ? advance() : close()"
            >{{ queue.length > 1 ? t('mcp.approval.next') : t('mcp.approval.close') }}</VxButton
          >
          <template v-else>
            <VxButton variant="secondary" :disabled="busy" @click="decide(false)">{{
              t('mcp.approval.reject')
            }}</VxButton>
            <VxButton
              v-if="item?.kind === 'archive_request'"
              :loading="busy"
              :disabled="locked"
              @click="decide(true)"
              >{{ t('mcp.approval.chooseFile') }}</VxButton
            >
            <VxButton v-else :loading="busy" :disabled="locked" @click="decide(true)">{{
              approveText
            }}</VxButton>
          </template>
        </div>
      </div>
    </template>
  </VxModal>
</template>

<style scoped lang="scss">
.mcp-approval-chip {
  position: fixed;
  top: 21px;
  right: 30px;
  z-index: var(--z-index-dropdown);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px;
  color: color-mix(in srgb, var(--color-warning) 50%, var(--color-black));
  font: inherit;
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
  background: color-mix(in srgb, var(--color-warning-soft) 70%, var(--color-white));
  border: 1px solid color-mix(in srgb, var(--color-warning) 35%, var(--color-white));
  border-radius: var(--radius-pill);
  cursor: pointer;

  &:hover {
    background: var(--color-warning-soft);
  }

  &:focus-visible {
    outline: 2px solid var(--color-accent);
    outline-offset: 2px;
  }
}

.mcp-approval__client {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.mcp-approval__avatar {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  color: var(--color-accent-strong);
  font-size: 10.5px;
  font-weight: var(--font-weight-bold);
  background: var(--color-accent-soft);
  border-radius: var(--radius-sm);
}

:deep(.tool-notice) {
  margin-bottom: var(--space-3);
}

section + section,
section + .tool-notice,
.mcp-approval__files + .tool-notice {
  margin-top: var(--space-3);
}

.mcp-approval__mod {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: var(--space-3) var(--space-4);
  background: var(--color-surface-soft);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);

  strong {
    color: var(--color-text);
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-semibold);
    overflow-wrap: anywhere;
  }

  span {
    color: var(--color-text-muted);
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }
}

.mcp-approval__label {
  margin: 0 0 6px;
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
}

.mcp-approval__steps {
  display: grid;
  gap: 4px;
  margin: 0;
  padding-left: 20px;
  color: var(--color-text);
  font-size: var(--font-size-sm);
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.mcp-approval__changes {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);

  .mcp-approval__label {
    flex: 0 0 100%;
    margin: 0;
  }

  .tool-tag.is-warn {
    color: color-mix(in srgb, var(--color-warning) 50%, var(--color-black));
    background: color-mix(in srgb, var(--color-warning-soft) 55%, var(--color-white));
  }
}

.mcp-approval__muted {
  color: var(--color-text-muted);
  font-size: 12.5px;
}

.mcp-approval__link {
  padding: 0;
  color: var(--color-accent-strong);
  font: inherit;
  font-size: 12.5px;
  text-decoration: underline;
  text-underline-offset: 2px;
  background: transparent;
  border: 0;
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--color-accent);
    outline-offset: 2px;
  }
}

.mcp-approval__files {
  max-height: 160px;
  margin: var(--space-2) 0 0;
  padding: var(--space-2) var(--space-3);
  overflow: auto;
  font-family: var(--font-family-mono);
  font-size: 12px;
  line-height: 1.6;
  list-style: none;
  background: var(--color-surface-soft);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);

  li {
    overflow-wrap: anywhere;
  }
}

.mcp-approval__notes {
  margin: 0;
  padding-left: 18px;
}

.mcp-approval__hint {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: var(--space-3) 0 0;
  color: var(--color-text-muted);
  font-size: 12.5px;
  line-height: 1.6;

  :deep(svg) {
    flex: 0 0 auto;
    margin-top: 3px;
  }
}

.mcp-approval__reason {
  blockquote {
    margin: 0;
    padding: var(--space-2) var(--space-3);
    color: var(--color-text-secondary);
    font-size: 12.5px;
    line-height: 1.6;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    border-left: 3px solid var(--color-border);
  }
}

.mcp-approval__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  width: 100%;
}

.mcp-approval__pager,
.mcp-approval__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.mcp-approval__actions {
  margin-left: auto;
}
</style>
