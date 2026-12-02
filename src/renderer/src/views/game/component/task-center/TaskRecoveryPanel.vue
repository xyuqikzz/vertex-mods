<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { VxButton, VxSelect, VxConfirmModal } from '@renderer/component/vertex-ui'
import { copyText } from '@renderer/component/mcp/mcp-view.js'
import McpRuleDiff from '@renderer/component/mcp/McpRuleDiff.vue'
import { mcpRequest, mcpState, openMcpApprovals } from '@renderer/component/mcp/mcp-state.js'

const props = defineProps({ jobId: { type: String, required: true } })
const { t } = useI18n()
const evidence = ref(null),
  panel = ref({ shares: [], drafts: [] }),
  recipient = ref(''),
  busy = ref(false),
  error = ref('')
const confirming = ref('')
let serial = 0
const choices = computed(() =>
  (mcpState.snapshot?.clients || [])
    .filter(
      (c) =>
        !c.revoked &&
        evidence.value?.gameId &&
        (c.allGames || c.gameIds.includes(evidence.value.gameId))
    )
    .map((c) => ({ value: c.id, label: c.name }))
)
const clientName = (id) => (mcpState.snapshot?.clients || []).find((c) => c.id === id)?.name || id
const copied = ref('')
async function copyRequest(grant) {
  try {
    if (await copyText(t('mcp.recovery.request', { gameId: grant.gameId, taskRef: grant.id })))
      copied.value = grant.id
    else error.value = 'copy_failed'
  } catch {
    error.value = 'copy_failed'
  }
}
async function readPanel() {
  const request = ++serial
  try {
    const result = await mcpRequest({ action: 'recoveryPanel', jobId: props.jobId })
    if (request === serial) panel.value = result
  } catch (e) {
    if (request === serial) error.value = e.code
  }
}
async function act(action, extra = {}) {
  if (busy.value) return false
  busy.value = true
  error.value = ''
  try {
    const result = await mcpRequest({ action, jobId: props.jobId, ...extra })
    if (action === 'recoveryEvidence') evidence.value = result
    await readPanel()
  } catch (e) {
    error.value = e.code
    if (e.code === 'plan_changed') evidence.value = null
    return { success: false, message: t('mcp.errors.' + e.code) }
  } finally {
    busy.value = false
  }
}
onMounted(readPanel)
watch(() => mcpState.snapshot, readPanel)
</script>

<template>
  <section class="recovery-panel" :aria-label="t('mcp.recovery.title')">
    <h3>{{ t('mcp.recovery.title') }}</h3>
    <VxButton v-if="!evidence" size="sm" :loading="busy" @click="act('recoveryEvidence')">{{
      t('mcp.recovery.inspect')
    }}</VxButton>
    <template v-else>
      <p>{{ t('mcp.recovery.category.' + evidence.evidence.category) }}</p>
      <p v-if="evidence.evidence.itemTitle">{{ evidence.evidence.itemTitle }}</p>
      <details>
        <summary>{{ t('mcp.recovery.evidence') }}</summary>
        <pre class="vx-ui-scrollbar">{{ JSON.stringify(evidence.evidence, null, 2) }}</pre>
      </details>
      <div v-if="choices.length" class="recovery-panel__actions">
        <VxSelect
          v-model="recipient"
          :options="choices"
          :label="t('mcp.recovery.recipient')"
          :placeholder="t('mcp.recovery.recipient')"
        />
        <VxButton
          size="sm"
          :loading="busy"
          :disabled="!choices.some((c) => c.value === recipient)"
          @click="act('shareRecovery', { clientId: recipient, stamp: evidence.stamp })"
          >{{ t('mcp.recovery.share') }}</VxButton
        >
      </div>
      <p v-else>{{ t('mcp.recovery.noClient') }}</p>
    </template>
    <div v-for="g in panel.shares" :key="g.id" class="recovery-panel__actions">
      <span>{{ t('mcp.recovery.shared', { client: clientName(g.principalId) }) }}</span>
      <VxButton size="sm" variant="ghost" @click="copyRequest(g)">{{
        t(copied === g.id ? 'mcp.recovery.copied' : 'mcp.recovery.copy')
      }}</VxButton>

      <VxButton
        size="sm"
        variant="ghost"
        :disabled="busy"
        @click="act('revokeRecovery', { taskRef: g.id })"
        >{{ t('mcp.recovery.revoke') }}</VxButton
      >
    </div>
    <p v-if="error" role="alert">{{ t('mcp.errors.' + error) }}</p>
    <article v-for="draft in panel.drafts" :key="draft.id">
      <h4>
        {{
          t('mcp.recovery.draft', {
            client: draft.local ? t('mcp.recovery.local') : clientName(draft.principalId)
          })
        }}
      </h4>
      <McpRuleDiff :preview="draft.preview" />
      <VxButton
        v-if="draft.local && draft.status === 'awaiting_confirmation'"
        size="sm"
        @click="confirming = draft.id"
        >{{ t('mcp.recovery.save') }}</VxButton
      >
      <VxButton
        v-else-if="draft.status === 'awaiting_confirmation'"
        size="sm"
        @click="openMcpApprovals(draft.id)"
        >{{ t('mcp.approval.review') }}</VxButton
      >
      <p v-else>{{ t('mcp.recovery.draftStatus', { status: t('mcp.state.' + draft.status) }) }}</p>
    </article>
    <VxConfirmModal
      :model-value="!!confirming"
      :title="t('mcp.recovery.save')"
      :description="t('mcp.recovery.confirm')"
      :confirm-text="t('mcp.recovery.save')"
      :cancel-text="t('ui.cancel')"
      :confirm-action="() => act('saveLocalRecovery', { draftId: confirming })"
      @update:model-value="!$event && (confirming = '')"
    />
  </section>
</template>

<style scoped>
.recovery-panel {
  display: grid;
  gap: var(--space-2, 8px);
  margin: 12px 0;
  padding: 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md, 8px);
}
.recovery-panel h3,
.recovery-panel h4,
.recovery-panel p {
  margin: 0;
}
.recovery-panel__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.recovery-panel pre {
  max-height: 180px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.recovery-panel article {
  display: grid;
  gap: 8px;
  min-width: 0;
}
</style>
