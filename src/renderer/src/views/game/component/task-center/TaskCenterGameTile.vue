<script setup>
import { computed } from 'vue'
import { ToolIcon, coverPlaceholderTone } from '@renderer/component/tool-page'
import { markTaskCenterCoverFailed, resolveTaskCenterGameArt } from './task-center-game-art.js'

// 任务、侧栏和详情共用的游戏图标。纯装饰，名称由旁边的文字给出。
const props = defineProps({
  gameKey: { type: String, default: '' },
  gameName: { type: String, default: '' },
  gameRoot: { type: String, default: '' },
  size: { type: Number, default: 32 }
})

const art = computed(() =>
  resolveTaskCenterGameArt({
    gameRoot: props.gameRoot,
    gameKey: props.gameKey,
    gameName: props.gameName
  })
)
const tileStyle = computed(() => ({
  '--task-game-tile-size': `${props.size}px`,
  background:
    art.value.cover || !art.value.initial
      ? undefined
      : coverPlaceholderTone(props.gameKey || props.gameName)
}))
const radiusClass = computed(() =>
  props.size >= 40 ? 'is-large' : props.size <= 24 ? 'is-small' : ''
)
</script>

<template>
  <span
    class="task-game-tile"
    :class="[radiusClass, { 'is-unknown': !art.cover && !art.initial }]"
    :style="tileStyle"
    aria-hidden="true"
  >
    <img
      v-if="art.cover"
      :src="art.cover"
      alt=""
      draggable="false"
      @error="markTaskCenterCoverFailed(art.cover)"
    />
    <template v-else-if="art.initial">{{ art.initial }}</template>
    <ToolIcon v-else name="package" :size="Math.round(size / 2)" />
  </span>
</template>

<style scoped lang="scss">
.task-game-tile {
  position: relative;
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: var(--task-game-tile-size);
  height: var(--task-game-tile-size);
  overflow: hidden;
  color: var(--color-white);
  font-size: calc(var(--task-game-tile-size) * 0.46);
  font-weight: var(--font-weight-semibold);
  line-height: 1;
  background: var(--color-surface-strong);
  border-radius: var(--radius-md);

  // 内描边：浅色封面也有边界。
  &::after {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.08);
    content: '';
    pointer-events: none;
  }

  &.is-small {
    border-radius: var(--radius-sm);
  }

  &.is-large {
    border-radius: var(--radius-lg);
  }

  &.is-unknown {
    color: var(--color-text-muted);
  }

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
}
</style>
