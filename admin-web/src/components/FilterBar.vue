<script setup lang="ts">
/**
 * 结构化筛选卡片：统一顶置小标签（label-position="top"）+ 36px 控件底对齐。
 * - 默认模式：横向自适应排列，右侧操作按钮自动贴底对齐（适合 1–4 项常规筛选）。
 * - grid 模式：12 列结构化 CSS Grid（支持 el-form-item 上写 --span: 3 等列跨度）+ 底部独立操作栏（#footer 放勾选条件，#actions 放重置/查询）。
 */
withDefaults(
  defineProps<{
    /** 开启 12 列结构化网格 + 独立底栏模式（适合多条件高频检索页） */
    grid?: boolean
  }>(),
  { grid: false },
)

defineSlots<{
  default?: () => unknown
  /** grid 模式下底栏左侧（如「排除已封禁」「含下级」等辅助开关） */
  footer?: () => unknown
  /** 查询 / 重置 / 导出按钮区 */
  actions?: () => unknown
}>()
</script>

<template>
  <section class="filter-bar panel" :class="{ 'is-grid': grid }">
    <el-form label-position="top" class="filter-form" @submit.prevent>
      <div class="filter-fields">
        <slot />
        <div v-if="!grid && $slots.actions" class="filter-actions-inline">
          <slot name="actions" />
        </div>
      </div>

      <div v-if="grid && ($slots.footer || $slots.actions)" class="filter-footer">
        <div class="filter-footer-left">
          <slot name="footer" />
        </div>
        <div v-if="$slots.actions" class="filter-footer-right">
          <slot name="actions" />
        </div>
      </div>
    </el-form>
  </section>
</template>

<style scoped>
.filter-bar {
  padding: 16px 20px 18px;
  margin-bottom: 18px;
}

/* ---- 默认模式：顶置标签 + 底部平齐 ---- */
.filter-fields {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 14px 16px;
}

.filter-fields :deep(.el-form-item) {
  margin: 0;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  min-width: 0;
}

.filter-fields :deep(.el-form-item__label) {
  height: auto;
  line-height: 16px;
  margin-bottom: 6px;
  padding: 0;
  font-size: 12px;
  font-weight: 500;
  color: var(--el-text-color-secondary);
}

.filter-fields :deep(.el-form-item__content) {
  line-height: var(--el-component-size);
  min-height: var(--el-component-size);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
}

.filter-actions-inline {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: var(--el-component-size);
  flex-shrink: 0;
}

/* ---- 结构化 12 列网格模式 ---- */
.filter-bar.is-grid {
  padding: 18px 20px 14px;
}

.filter-bar.is-grid .filter-fields {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  align-items: end;
  gap: 14px 16px;
}

.filter-bar.is-grid .filter-fields :deep(.el-form-item) {
  grid-column: span var(--span, 3);
}

.filter-bar.is-grid .filter-fields :deep(.el-input),
.filter-bar.is-grid .filter-fields :deep(.el-select),
.filter-bar.is-grid .filter-fields :deep(.el-date-editor) {
  width: 100% !important;
}

.filter-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--as-border-subtle);
}

.filter-footer-left,
.filter-footer-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.filter-footer-right {
  margin-left: auto;
  gap: 8px;
}

@media (max-width: 1200px) {
  .filter-bar.is-grid .filter-fields {
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }
  .filter-bar.is-grid .filter-fields :deep(.el-form-item) {
    grid-column: span min(var(--span, 3), 6);
  }
}

@media (max-width: 960px) {
  .filter-bar {
    padding: 14px 16px;
  }
  .filter-fields {
    display: grid;
    grid-template-columns: 1fr;
    gap: 12px;
  }
  .filter-bar.is-grid .filter-fields {
    grid-template-columns: 1fr;
  }
  .filter-bar.is-grid .filter-fields :deep(.el-form-item) {
    grid-column: span 1;
  }
  .filter-fields :deep(.el-form-item__content > *) {
    width: 100% !important;
  }
  .filter-actions-inline {
    margin-left: 0;
    justify-content: flex-start;
  }
}
</style>
