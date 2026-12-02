<script setup>
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { VxSegmented } from '@renderer/component/vertex-ui'
import { collapseDiff, diffLines, previewMappings } from './mcp-view.js'

// 规则审批单主体：当前规则与草案的行级差异，以及样本包预演得到的路径映射。
const props = defineProps({
  preview: { type: Object, required: true }
})
const { t } = useI18n()
const tab = ref('diff')
const tabs = computed(() => [
  { value: 'diff', label: t('mcp.approval.rule.diff') },
  { value: 'preview', label: t('mcp.approval.rule.preview') }
])
const lines = computed(() =>
  diffLines(props.preview.current?.text || '', props.preview.proposed?.text || '')
)
const shown = computed(() => collapseDiff(lines.value))
const added = computed(() => lines.value.filter((line) => line.type === 'add').length)
const removed = computed(() => lines.value.filter((line) => line.type === 'remove').length)
const truncated = computed(
  () => props.preview.current?.truncated || props.preview.proposed?.truncated
)
const mappings = computed(() => previewMappings(props.preview.sample))
const sign = { add: '+', remove: '−', same: ' ' }
</script>

<template>
  <div class="mcp-rule">
    <p v-if="preview.partial">{{ t('mcp.approval.partialRule') }}</p>
    <div class="mcp-rule__bar">
      <VxSegmented v-model="tab" :options="tabs" />
      <span v-if="tab === 'diff'" class="mcp-rule__counts">
        <span class="is-add">{{ t('mcp.approval.rule.added', { count: added }) }}</span>
        <span class="is-remove">{{ t('mcp.approval.rule.removed', { count: removed }) }}</span>
      </span>
    </div>
    <template v-if="tab === 'diff'">
      <p v-if="!added && !removed" class="mcp-rule__empty">
        {{ t('mcp.approval.rule.unchanged') }}
      </p>
      <div
        v-else
        class="mcp-rule__diff vx-ui-scrollbar"
        role="table"
        :aria-label="t('mcp.approval.rule.diff')"
      >
        <div
          v-for="(line, index) in shown"
          :key="index"
          class="mcp-rule__line"
          :class="`is-${line.type}`"
          role="row"
        >
          <template v-if="line.type === 'skip'">
            <span class="mcp-rule__sign" aria-hidden="true">⋯</span>
            <span role="cell">{{ t('mcp.approval.rule.skipped', { count: line.count }) }}</span>
          </template>
          <template v-else>
            <span class="mcp-rule__sign" role="cell">{{ sign[line.type] }}</span>
            <span class="mcp-rule__text" role="cell">{{ line.text }}</span>
          </template>
        </div>
      </div>
      <p v-if="truncated" class="mcp-rule__note">{{ t('mcp.approval.rule.truncated') }}</p>
    </template>
    <template v-else>
      <p v-if="!preview.sample" class="mcp-rule__empty">{{ t('mcp.approval.rule.noSample') }}</p>
      <p v-else-if="!mappings.length" class="mcp-rule__empty">
        {{ preview.sample.message || t('mcp.approval.rule.noMappings') }}
      </p>
      <div v-else class="mcp-rule__table vx-ui-scrollbar">
        <table>
          <thead>
            <tr>
              <th scope="col">{{ t('mcp.approval.rule.packagePath') }}</th>
              <th scope="col">{{ t('mcp.approval.rule.targetPath') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(row, index) in mappings"
              :key="index"
              :class="{ 'is-unmatched': !row.matched }"
            >
              <td>{{ row.from }}</td>
              <td>
                <span v-if="row.matched">{{ row.to }}</span>
                <span v-else class="tool-status is-warning">{{
                  t('mcp.approval.rule.unmatched')
                }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>

<style scoped lang="scss">
.mcp-rule {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.mcp-rule__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.mcp-rule__counts {
  display: inline-flex;
  gap: var(--space-3);
  font-size: var(--font-size-xs);
  font-variant-numeric: tabular-nums;

  .is-add {
    color: var(--color-success-strong);
  }

  .is-remove {
    color: var(--color-danger-strong);
  }
}

.mcp-rule__diff,
.mcp-rule__table {
  max-height: 280px;
  overflow: auto;
  background: var(--color-surface-soft);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.mcp-rule__diff {
  padding: var(--space-1) 0;
  font-family: var(--font-family-mono);
  font-size: 12px;
  line-height: 1.55;
}

.mcp-rule__line {
  display: flex;
  gap: var(--space-2);
  padding: 0 var(--space-3);
  white-space: pre;

  &.is-add {
    color: var(--color-success-strong);
    background: color-mix(in srgb, var(--color-success-soft) 70%, transparent);
  }

  &.is-remove {
    color: var(--color-danger-strong);
    background: color-mix(in srgb, var(--color-danger-soft) 70%, transparent);
  }

  &.is-skip {
    color: var(--color-text-muted);
    font-family: var(--font-family-base);
  }
}

.mcp-rule__sign {
  flex: 0 0 12px;
  text-align: center;
  user-select: none;
}

.mcp-rule__table {
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }

  th {
    position: sticky;
    top: 0;
    padding: 6px var(--space-3);
    color: var(--color-text-secondary);
    font-weight: var(--font-weight-semibold);
    text-align: left;
    background: var(--color-surface);
    border-bottom: 1px solid var(--color-border);
  }

  td {
    padding: 5px var(--space-3);
    font-family: var(--font-family-mono);
    overflow-wrap: anywhere;
    vertical-align: top;
    border-bottom: 1px solid var(--color-surface-strong);
  }

  tr:last-child td {
    border-bottom: 0;
  }
}

.mcp-rule__empty,
.mcp-rule__note {
  margin: 0;
  color: var(--color-text-muted);
  font-size: 12.5px;
  line-height: 1.6;
}

.mcp-rule__empty {
  padding: var(--space-4);
  text-align: center;
  background: var(--color-surface-soft);
  border: 1px dashed var(--color-border);
  border-radius: var(--radius-md);
}
</style>
