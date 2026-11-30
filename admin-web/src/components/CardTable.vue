<script setup lang="ts">
import { ElTableColumn } from 'element-plus'
import { CopyDocument } from '@element-plus/icons-vue'
import type { Card, ListSort } from '@/types'
import { copyText } from '@/utils/clipboard'
import {
  FROZEN_BY_LABEL,
  cardDevicesText,
  cardExpireText,
  cardRemainText,
  cardStatus,
  fmtDuration,
  fmtMoney,
  fmtTime,
  shortHwid,
} from '@/utils/format'

/** 卡密表格（管理端 / 代理端共用）；操作列通过 #actions 插槽提供 */
withDefaults(
  defineProps<{
    cards: Card[]
    loading?: boolean
    showCost?: boolean
    appName?: (appId: string) => string
    /** 当前排序（服务端排序；用于重建表格时保留表头箭头） */
    sort?: ListSort | null
  }>(),
  { loading: false, showCost: false, appName: (id: string) => id, sort: null },
)

const emit = defineEmits<{
  'selection-change': [rows: Card[]]
  detail: [card: Card]
  'sort-change': [sort: ListSort | null]
}>()

function onSortChange(e: { prop?: string | null; order: 'ascending' | 'descending' | null }): void {
  emit('sort-change', e.prop && e.order ? { prop: e.prop, order: e.order === 'ascending' ? 'asc' : 'desc' } : null)
}
const defaultSort = (s: ListSort | null) =>
  s ? { prop: s.prop, order: s.order === 'asc' ? ('ascending' as const) : ('descending' as const) } : undefined

const unbindText = (c: Card): string => `${c.unbind_count} / ${(c.max_unbinds ?? -1) < 0 ? '∞' : c.max_unbinds}`
const unbindHint = (c: Card): string => {
  const limit = c.max_unbinds ?? -1
  const extra = c.extra_unbinds ?? 0
  if (limit < 0) return `已解绑 ${c.unbind_count} 次，应用不限解绑次数`
  return `已解绑 ${c.unbind_count} 次 / 上限 ${limit}（应用上限 ${limit - extra}${extra ? `，单卡追加 ${extra > 0 ? '+' : ''}${extra}` : ''}）`
}

const devicePct = (c: Card): number => {
  const max = c.max_devices || 1
  const cur = c.devices?.length ?? 0
  return Math.min(100, Math.round((cur / max) * 100))
}

defineSlots<{ actions?: (props: { row: Card }) => unknown }>()

const Col = ElTableColumn<Card>

const devicesOf = (c: Card) => c.devices ?? []
</script>

<template>
  <el-table
    v-loading="loading"
    :data="cards"
    row-key="card_key"
    size="small"
    empty-text="没有符合条件的卡密"
    :default-sort="defaultSort(sort)"
    @selection-change="(rows: Card[]) => emit('selection-change', rows)"
    @sort-change="onSortChange"
  >
    <Col type="selection" width="42" reserve-selection />
    <Col prop="id" label="卡密" min-width="260" sortable="custom">
      <template #default="{ row }: { row: Card }">
        <div class="key-cell">
          <el-link
            type="primary"
            underline="never"
            class="mono key-link"
            :class="{ banned: row.status === 'banned' }"
            @click="emit('detail', row)"
          >
            {{ row.card_key }}
          </el-link>
          <el-tooltip content="复制卡密" placement="top" :show-after="200">
            <button type="button" class="copy-btn" aria-label="复制卡密" @click.stop="copyText(row.card_key)">
              <el-icon :size="13"><CopyDocument /></el-icon>
            </button>
          </el-tooltip>
        </div>
      </template>
    </Col>
    <Col label="应用" min-width="110" show-overflow-tooltip>
      <template #default="{ row }: { row: Card }">{{ appName(row.app_id) }}</template>
    </Col>
    <Col prop="card_type" label="卡种" min-width="115" sortable="custom">
      <template #default="{ row }: { row: Card }">
        <span class="type-pill">
          {{ row.card_type }}<span class="muted"> · {{ fmtDuration(row.duration_seconds) }}</span>
        </span>
      </template>
    </Col>
    <Col prop="status" label="状态" width="112" align="center" sortable="custom">
      <template #default="{ row }: { row: Card }">
        <div class="status-cell">
          <el-tooltip
            v-if="row.status === 'banned' && row.ban_until"
            :content="`封禁至 ${fmtTime(row.ban_until)}`"
            placement="top"
          >
            <el-tag :type="cardStatus(row).type" size="small" class="status-tag ban-until">
              <i class="status-dot" />{{ cardStatus(row).label }}
            </el-tag>
          </el-tooltip>
          <el-tag v-else :type="cardStatus(row).type" size="small" class="status-tag">
            <i class="status-dot" />{{ cardStatus(row).label }}
          </el-tag>
          <el-tooltip v-if="row.frozen_by" placement="top">
            <template #content>
              <div>来源：{{ FROZEN_BY_LABEL[row.frozen_by] ?? row.frozen_by }}</div>
              <div>冻结时间：{{ fmtTime(row.frozen_at) }}</div>
            </template>
            <el-tag type="warning" size="small" effect="plain" class="frozen-tag">已冻结</el-tag>
          </el-tooltip>
        </div>
      </template>
    </Col>
    <Col prop="expire_at" label="到期时间" min-width="154" sortable="custom">
      <template #default="{ row }: { row: Card }">
        <span class="num" :class="{ muted: row.status === 'unused' || !!row.frozen_by }">{{
          cardExpireText(row)
        }}</span>
      </template>
    </Col>
    <Col label="剩余" min-width="116">
      <template #default="{ row }: { row: Card }">
        <span class="num">{{ cardRemainText(row) }}</span><span v-if="row.frozen_by" class="frozen-suffix"
          >(已冻结)</span
        >
        <div
          v-if="row.points !== null && row.points !== undefined"
          class="num"
          :class="{ muted: row.points > 0, 'points-out': row.points <= 0 }"
        >
          {{ row.points }} 点
        </div>
      </template>
    </Col>
    <Col label="设备" width="90" align="center">
      <template #default="{ row }: { row: Card }">
        <el-tooltip v-if="devicesOf(row).length" placement="top">
          <template #content>
            <div v-for="d in devicesOf(row)" :key="d.hwid" class="mono">{{ shortHwid(d.hwid, 16) }}</div>
          </template>
          <div class="dev-cell">
            <span class="devices num">{{ cardDevicesText(row) }}</span>
            <span class="dev-bar"
              ><i :class="{ full: devicePct(row) >= 100 }" :style="{ width: devicePct(row) + '%' }"
            /></span>
          </div>
        </el-tooltip>
        <div v-else class="dev-cell">
          <span class="muted num">{{ cardDevicesText(row) }}</span>
          <span class="dev-bar"><i style="width: 0%" /></span>
        </div>
      </template>
    </Col>
    <Col prop="unbind_count" label="解绑" width="84" align="center" sortable="custom">
      <template #default="{ row }: { row: Card }">
        <el-tooltip :content="unbindHint(row)" placement="top">
          <span class="unbinds num">{{ unbindText(row) }}</span>
        </el-tooltip>
      </template>
    </Col>
    <Col prop="login_count" label="登录" width="74" align="center" sortable="custom" class-name="num" />
    <Col prop="last_login_at" label="最后登录" min-width="154" sortable="custom">
      <template #default="{ row }: { row: Card }"
        ><span class="num">{{ fmtTime(row.last_login_at) }}</span></template
      >
    </Col>
    <Col label="生成者" min-width="105" show-overflow-tooltip>
      <template #default="{ row }: { row: Card }">
        <span v-if="row.owner_agent_id">{{ row.owner_agent_name ?? '#' + row.owner_agent_id }}</span>
        <span v-else class="muted">管理员</span>
      </template>
    </Col>
    <Col v-if="showCost" prop="cost" label="成本" width="90" align="right" sortable="custom" class-name="num">
      <template #default="{ row }: { row: Card }">{{ row.cost === null ? '-' : fmtMoney(row.cost) }}</template>
    </Col>
    <Col prop="note" label="备注" min-width="126" show-overflow-tooltip />
    <Col label="操作" width="132" fixed="right">
      <template #default="{ row }: { row: Card }">
        <slot name="actions" :row="row" />
      </template>
    </Col>
  </el-table>
</template>

<style scoped>
.key-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
}
.key-link {
  font-weight: 600;
  white-space: nowrap;
}
.key-link.banned {
  color: var(--el-color-danger);
  text-decoration: line-through;
}
.copy-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--el-text-color-placeholder);
  cursor: pointer;
  opacity: 0;
  transition:
    opacity 0.14s ease,
    background-color 0.14s ease,
    color 0.14s ease;
}
.key-cell:hover .copy-btn,
.copy-btn:focus-visible {
  opacity: 1;
}
.copy-btn:hover {
  background: var(--as-bg-subtle);
  color: var(--el-text-color-primary);
}
.type-pill {
  font-size: 12.5px;
}
.status-cell {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
}
.status-tag {
  display: inline-flex;
  align-items: center;
}
.status-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  margin-right: 5px;
  vertical-align: middle;
}
.points-out {
  color: var(--el-color-danger);
  font-weight: 600;
}
.frozen-tag {
  margin-top: 1px;
}
.frozen-suffix {
  margin-left: 3px;
  font-size: 12px;
  color: var(--el-color-warning);
}
.ban-until {
  cursor: default;
  border-style: dashed;
}
.dev-cell {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  min-width: 54px;
}
.dev-bar {
  width: 48px;
  height: 4px;
  border-radius: 9999px;
  background: var(--as-bg-subtle);
  overflow: hidden;
  display: block;
}
.dev-bar i {
  display: block;
  height: 100%;
  border-radius: 9999px;
  background: var(--el-color-primary);
  transition: width 0.25s ease;
}
.dev-bar i.full {
  background: var(--el-color-warning);
}
.devices,
.unbinds {
  cursor: default;
  font-size: 12.5px;
}
.unbinds {
  border-bottom: 1px dashed var(--as-border-strong);
}
</style>
