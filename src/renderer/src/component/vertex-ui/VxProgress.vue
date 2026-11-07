<script setup>
import { computed } from 'vue'

const props = defineProps({
  value: { type: Number, default: 0 },
  tone: { type: String, default: 'primary' },
  // 拿不到真实进度时用：不显示具体数值，只表示仍在进行。
  indeterminate: { type: Boolean, default: false }
})

const normalizedValue = computed(() => Math.max(0, Math.min(100, Number(props.value) || 0)))
</script>

<template>
  <div
    class="vx-progress"
    :class="[`vx-progress-${tone}`, { 'is-indeterminate': indeterminate }]"
    role="progressbar"
    :aria-valuenow="indeterminate ? undefined : normalizedValue"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-busy="indeterminate ? 'true' : undefined"
  >
    <span :style="indeterminate ? undefined : { width: `${normalizedValue}%` }"></span>
  </div>
</template>

<style scoped lang="scss">
.vx-progress {
  width: min(420px, 100%);
  height: 8px;
  overflow: hidden;
  background: var(--color-surface-strong);
  border-radius: var(--radius-pill);
}

.vx-progress span {
  display: block;
  height: 100%;
  background: var(--color-accent);
  border-radius: inherit;
  transition: width var(--duration-base) var(--ease-standard);
}

.vx-progress-success span {
  background: var(--color-success);
}

.vx-progress-warning span {
  background: var(--color-warning);
}

.vx-progress-danger span {
  background: var(--color-danger);
}

.vx-progress.is-indeterminate span {
  width: 40%;
  transition: none;
  animation: vx-progress-indeterminate 1.4s var(--ease-standard) infinite;
}

@keyframes vx-progress-indeterminate {
  from {
    transform: translateX(-100%);
  }

  to {
    transform: translateX(250%);
  }
}

@media (prefers-reduced-motion: reduce) {
  .vx-progress.is-indeterminate span {
    width: 100%;
    opacity: 0.45;
    animation: none;
  }
}
</style>
