<script setup lang="ts">
import type { Component } from 'vue'

/**
 * KPI 卡片：支持标准卡片态（card）与横向堆叠 Bento 行态（row）。
 * 传 to 时整卡可点击跳转，悬停呈现轻抬升与方向箭头反馈。
 */
withDefaults(
  defineProps<{
    label: string
    value: string | number
    tone?: 'default' | 'success' | 'warning' | 'danger' | 'primary'
    icon?: Component
    /** 补充说明 */
    hint?: string
    /** 点击跳转 */
    to?: string
    /** 紧凑模式（对话框 / 次级区域） */
    compact?: boolean
    /** 排版模式：card 标准纵向卡片 / row 横向紧凑条（适合 Bento 侧栏堆叠） */
    layout?: 'card' | 'row'
  }>(),
  { tone: 'default', compact: false, layout: 'card' },
)
</script>

<template>
  <component
    :is="to ? 'router-link' : 'div'"
    :to="to"
    class="stat panel"
    :class="[tone, layout, { compact, link: !!to }]"
  >
    <template v-if="layout === 'row'">
      <span v-if="icon" class="icon-wrap" aria-hidden="true">
        <el-icon :size="18"><component :is="icon" /></el-icon>
      </span>
      <div class="row-meta">
        <span class="label">{{ label }}</span>
        <span v-if="hint" class="row-hint">{{ hint }}</span>
      </div>
      <div class="row-right">
        <span class="value num">{{ value }}</span>
        <span v-if="to" class="arrow" aria-hidden="true">→</span>
      </div>
    </template>

    <template v-else>
      <div class="stat-top">
        <span class="label">{{ label }}</span>
        <span v-if="icon" class="icon-wrap" aria-hidden="true">
          <el-icon :size="compact ? 16 : 18"><component :is="icon" /></el-icon>
        </span>
      </div>
      <div class="value num">{{ value }}</div>
      <div v-if="hint || to" class="stat-foot">
        <span class="stat-hint">{{ hint || '查看详情' }}</span>
        <span v-if="to" class="arrow" aria-hidden="true">→</span>
      </div>
    </template>
  </component>
</template>

<style scoped>
.stat.panel {
  margin-top: 0;
  color: inherit;
  text-decoration: none;
  transition:
    border-color 0.18s ease,
    transform 0.18s ease,
    box-shadow 0.18s ease;
  --stat-icon-color: var(--el-text-color-secondary);
  --stat-accent-bg: var(--as-bg-subtle);
}

.stat.card {
  display: flex;
  flex-direction: column;
  padding: 18px 20px 16px;
}

.stat.row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 18px;
}

.stat.link:hover {
  border-color: var(--el-color-primary-light-5);
  box-shadow: var(--as-shadow-card-hover);
  transform: translateY(-1px);
}

.stat.compact {
  padding: 14px 16px;
}

.stat.primary {
  --stat-icon-color: var(--el-color-primary);
  --stat-accent-bg: var(--el-color-primary-light-9);
}
.stat.success {
  --stat-icon-color: var(--el-color-success);
  --stat-accent-bg: var(--el-color-success-light-9);
}
.stat.warning {
  --stat-icon-color: var(--el-color-warning);
  --stat-accent-bg: var(--el-color-warning-light-9);
}
.stat.danger {
  --stat-icon-color: var(--el-color-danger);
  --stat-accent-bg: var(--el-color-danger-light-9);
}

.stat-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  font-weight: 500;
  white-space: nowrap;
}

.stat.row .label {
  color: var(--el-text-color-primary);
  font-weight: 600;
  font-size: 13.5px;
}

.value {
  font-family: var(--as-font-display);
  font-size: 28px;
  font-weight: 700;
  line-height: 1.15;
  letter-spacing: -0.03em;
  color: var(--el-text-color-primary);
  word-break: break-all;
}

.stat.card .value {
  margin-top: 10px;
}

.stat.row .value {
  font-size: 22px;
}

.compact .value {
  font-size: 22px;
  margin-top: 6px;
}

.stat-foot {
  margin-top: 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.stat-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.row-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.row-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.arrow {
  font-size: 13px;
  color: var(--el-text-color-placeholder);
  transition:
    transform 0.16s ease,
    color 0.16s ease;
  flex: none;
}

.stat.link:hover .arrow {
  color: var(--el-color-primary);
  transform: translateX(2px);
}

.icon-wrap {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--stat-accent-bg);
  color: var(--stat-icon-color);
  border: 1px solid color-mix(in srgb, var(--stat-icon-color) 14%, transparent);
}

.stat.row .icon-wrap {
  width: 38px;
  height: 38px;
}

.compact .icon-wrap {
  width: 32px;
  height: 32px;
  border-radius: 8px;
}
</style>
