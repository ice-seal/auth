<script setup lang="ts">
import type { Card } from '@/types'
import { FROZEN_BY_LABEL, cardDevicesText, cardFrozenRemainText, fmtMoney, fmtTime } from '@/utils/format'

/** 卡密详情弹窗「详情」页的上半部分：封禁 / 冻结提示条，以及各项属性的网格 */
defineProps<{ card: Card }>()
</script>

<template>
  <div v-if="card.status === 'banned'" class="status-banner is-danger">
    <div class="banner-title">
      <b>封禁状态</b>
      <span class="num"> 到期：{{ card.ban_until ? `${fmtTime(card.ban_until)}（到期自动解封）` : '永久封禁' }} </span>
    </div>
    <div v-if="card.ban_reason" class="banner-desc">原因：{{ card.ban_reason }}</div>
  </div>

  <div v-if="card.frozen_by" class="status-banner is-warning">
    <div class="banner-title">
      <b>冻结中 · 来源：{{ FROZEN_BY_LABEL[card.frozen_by] ?? card.frozen_by }}</b>
      <span class="num">冻结时间：{{ fmtTime(card.frozen_at) }}</span>
    </div>
    <div class="banner-desc">
      冻结时剩余 <b>{{ cardFrozenRemainText(card) }}</b>（解冻后恢复为「解冻时间 + 此剩余时长」）
    </div>
  </div>

  <div class="detail-grid">
    <div class="detail-cell">
      <span class="detail-label">激活时间</span>
      <span class="detail-val num">{{ fmtTime(card.activated_at) }}</span>
    </div>
    <div class="detail-cell">
      <span class="detail-label">到期时间</span>
      <span class="detail-val num">
        {{
          card.status === 'unused'
            ? '-'
            : card.expire_at === null
              ? '永久'
              : card.frozen_by
                ? '冻结中，解冻后顺延'
                : fmtTime(card.expire_at)
        }}
      </span>
    </div>
    <div class="detail-cell">
      <span class="detail-label">创建时间</span>
      <span class="detail-val num">{{ fmtTime(card.created_at) }}</span>
    </div>

    <div class="detail-cell">
      <span class="detail-label">设备绑定</span>
      <span class="detail-val num">{{ cardDevicesText(card) }}</span>
    </div>
    <div class="detail-cell">
      <span class="detail-label">解绑次数</span>
      <span class="detail-val num">
        {{ card.unbind_count }} / {{ (card.max_unbinds ?? -1) < 0 ? '不限' : card.max_unbinds }}
        <span v-if="card.extra_unbinds" class="muted small"
          >（追加 {{ card.extra_unbinds > 0 ? '+' : '' }}{{ card.extra_unbinds }}）</span
        >
      </span>
    </div>
    <div class="detail-cell">
      <span class="detail-label">登录次数</span>
      <span class="detail-val num">{{ card.login_count }}</span>
    </div>

    <div class="detail-cell">
      <span class="detail-label">最后登录</span>
      <span class="detail-val num">
        {{ fmtTime(card.last_login_at) }}
        <span v-if="card.last_ip" class="muted small"> · {{ card.last_ip }}</span>
      </span>
    </div>
    <div class="detail-cell">
      <span class="detail-label">生成者</span>
      <span class="detail-val">{{
        card.owner_agent_id ? (card.owner_agent_name ?? '#' + card.owner_agent_id) : '管理员'
      }}</span>
    </div>
    <div class="detail-cell">
      <span class="detail-label">制卡成本</span>
      <span class="detail-val num">{{ card.cost === null ? '-' : '¥' + fmtMoney(card.cost) }}</span>
    </div>

    <div v-if="card.points !== null && card.points !== undefined" class="detail-cell">
      <span class="detail-label">剩余点数</span>
      <span class="detail-val num">
        <b>{{ card.points }}</b> / {{ card.points_total ?? '-' }}
        <span v-if="card.points <= 0" class="money-neg small">（已用完）</span>
      </span>
    </div>
    <div class="detail-cell">
      <span class="detail-label">批次号</span>
      <span class="detail-val mono">{{ card.batch_id || '-' }}</span>
    </div>
    <div class="detail-cell" :class="card.points !== null && card.points !== undefined ? '' : 'span-2'">
      <span class="detail-label">备注</span>
      <span class="detail-val">{{ card.note || '-' }}</span>
    </div>
  </div>
</template>

<style scoped>
.status-banner {
  padding: 10px 14px;
  border-radius: 9px;
  margin-bottom: 12px;
  font-size: 12.5px;
  line-height: 1.55;
}
.status-banner.is-danger {
  background: var(--el-color-danger-light-9);
  border: 1px solid var(--el-color-danger-light-7);
  color: var(--el-color-danger);
}
.status-banner.is-warning {
  background: var(--el-color-warning-light-9);
  border: 1px solid var(--el-color-warning-light-7);
  color: var(--el-color-warning);
}
.banner-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.banner-desc {
  margin-top: 4px;
  color: var(--el-text-color-regular);
  word-break: break-all;
}
.detail-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  background: var(--as-border-subtle);
  border: 1px solid var(--as-border-subtle);
  border-radius: 10px;
  overflow: hidden;
}
.detail-cell {
  background: var(--as-bg-card);
  padding: 10px 13px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.detail-cell.span-2 {
  grid-column: span 2;
}
.detail-label {
  font-size: 11.5px;
  color: var(--el-text-color-secondary);
}
.detail-val {
  font-size: 13px;
  font-weight: 500;
  color: var(--el-text-color-primary);
  word-break: break-word;
}
@media (max-width: 680px) {
  .detail-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .detail-cell.span-2 {
    grid-column: span 2;
  }
}
</style>
