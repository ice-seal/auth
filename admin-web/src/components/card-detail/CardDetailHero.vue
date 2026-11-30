<script setup lang="ts">
import { CopyDocument } from '@element-plus/icons-vue'
import type { Card } from '@/types'
import { cardStatus, fmtDuration } from '@/utils/format'
import { copyText } from '@/utils/clipboard'

/** 卡密详情弹窗顶部：卡号（可复制）、状态标签，以及应用 / 卡种 / 时长 / 点数 */
defineProps<{
  card: Card
  appName?: (appId: string) => string
}>()
</script>

<template>
  <div class="card-hero">
    <div class="hero-top">
      <div class="hero-key-wrap">
        <span class="mono hero-key">{{ card.card_key }}</span>
        <el-tooltip content="复制卡密" placement="top">
          <el-button
            size="small"
            link
            type="primary"
            :icon="CopyDocument"
            @click="copyText(card.card_key, '已复制卡密')"
          >
            <span class="sr-only">复制卡密</span>
          </el-button>
        </el-tooltip>
      </div>
      <div class="hero-badges">
        <el-tag :type="cardStatus(card).type" size="small" round>
          <i class="dot" />{{ cardStatus(card).label }}
        </el-tag>
        <el-tag v-if="card.frozen_by" type="warning" size="small" effect="dark" round>已冻结</el-tag>
      </div>
    </div>
    <div class="hero-pills">
      <span class="hero-pill">
        <span class="muted">应用</span>
        <b>{{ appName ? appName(card.app_id) : card.app_id }}</b>
      </span>
      <span class="hero-pill">
        <span class="muted">卡种</span>
        <b>{{ card.card_type }}</b>
      </span>
      <span class="hero-pill">
        <span class="muted">时长</span>
        <b class="num">{{ fmtDuration(card.duration_seconds) }}</b>
      </span>
      <span v-if="card.points !== null && card.points !== undefined" class="hero-pill">
        <span class="muted">点数</span>
        <b class="num">{{ card.points }} / {{ card.points_total ?? '-' }}</b>
      </span>
    </div>
  </div>
</template>

<style scoped>
.card-hero {
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border-subtle);
  margin-bottom: 14px;
}
.hero-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.hero-key-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.hero-key {
  font-size: 15px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  word-break: break-all;
}
.hero-badges {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.hero-pills {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--as-border-subtle);
}
.hero-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 9999px;
  background: var(--as-bg-card);
  border: 1px solid var(--as-border);
  font-size: 12px;
}
.hero-pill b {
  font-weight: 600;
  color: var(--el-text-color-primary);
}
</style>
