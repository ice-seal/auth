<script setup lang="ts">
/**
 * 页头：标题（可带当前应用 / 计数标签）+ 一句话说明 + 右侧主操作区。
 */
defineProps<{
  title: string
  description?: string
}>()

defineSlots<{
  /** 标题右侧的小元素（当前应用标签、计数标签等） */
  'title-extra'?: () => unknown
  /** 说明文字（需要富文本时代替 description） */
  description?: () => unknown
  /** 右侧操作区 */
  actions?: () => unknown
}>()
</script>

<template>
  <header class="page-header">
    <div class="ph-main">
      <h1 class="ph-title">
        <span>{{ title }}</span>
        <slot name="title-extra" />
      </h1>
      <p v-if="description || $slots.description" class="ph-desc">
        <slot name="description">{{ description }}</slot>
      </p>
    </div>
    <div v-if="$slots.actions" class="ph-actions">
      <slot name="actions" />
    </div>
  </header>
</template>

<style scoped>
.page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  margin-bottom: 22px;
}
.ph-main {
  min-width: 0;
  flex: 1;
}
.ph-title {
  margin: 0;
  font-family: var(--as-font-display);
  font-size: 22px;
  font-weight: 700;
  line-height: 30px;
  letter-spacing: -0.02em;
  color: var(--el-text-color-primary);
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.ph-desc {
  margin: 6px 0 0;
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
  max-width: 960px;
}
.ph-desc :deep(code) {
  font-size: 12px;
}
.ph-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
  flex: none;
  padding-top: 2px;
}
@media (max-width: 960px) {
  .page-header {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
    margin-bottom: 18px;
  }
  .ph-actions {
    justify-content: flex-start;
  }
}
</style>
