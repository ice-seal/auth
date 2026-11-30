<script setup lang="ts">
import { computed } from 'vue'
import { useAppsStore } from '@/stores/apps'
import { useCurrentApp } from '@/composables/useCurrentApp'

/** 页头里的「当前应用」提示胶囊：数据来自侧边栏选择器，切换入口只有侧边栏 */
const appsStore = useAppsStore()
const { current } = useCurrentApp()
const app = computed(() => appsStore.apps.find((a) => a.app_id === current.value) ?? null)
</script>

<template>
  <el-tooltip content="在左侧边栏切换当前应用" placement="bottom">
    <span v-if="app" class="app-pill">
      <i class="pill-dot" aria-hidden="true" />
      <span class="pill-name">{{ app.name }}</span>
      <span class="pill-sep">·</span>
      <span class="mono pill-id">{{ app.app_id }}</span>
    </span>
    <span v-else class="app-pill empty">未选择应用</span>
  </el-tooltip>
</template>

<style scoped>
.app-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 11px;
  border-radius: 9999px;
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1;
  color: var(--el-text-color-primary);
  cursor: default;
  vertical-align: middle;
}
.app-pill.empty {
  color: var(--el-text-color-secondary);
}
.pill-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--el-color-primary);
  flex: none;
}
.pill-name {
  font-weight: 600;
}
.pill-sep {
  color: var(--el-text-color-placeholder);
}
.pill-id {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
</style>
