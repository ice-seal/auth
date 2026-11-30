<script setup lang="ts" generic="T extends { date: string }">
import { computed } from 'vue'
import { fmtMoney } from '@/utils/format'
import type { TrendSeries } from './types'

/** 轻量分组柱状图（纯 CSS）；水平网格线 + 刻度 + 圆顶柱体 + 点状图例 */
const props = withDefaults(
  defineProps<{
    data: T[]
    series: TrendSeries<keyof T>[]
    height?: number
  }>(),
  { height: 170 },
)

function val(row: T, key: keyof T): number {
  const n = Number(row[key])
  return Number.isFinite(n) ? n : 0
}

const money = computed(() => props.series.length > 0 && props.series.every((s) => s.money))
const max = computed(() => {
  let m = 0
  for (const row of props.data) for (const s of props.series) m = Math.max(m, val(row, s.key))
  return m > 0 ? m : money.value ? 100 : 1
})

const tickText = (v: number): string => (money.value ? fmtMoney(v) : String(Math.round(v)))
const ticks = computed(() => {
  const hi = max.value
  const mid = hi / 2
  return tickText(hi) === tickText(mid) ? [hi] : [hi, mid]
})

function display(row: T, s: TrendSeries<keyof T>): string {
  const v = val(row, s.key)
  return s.money ? '¥' + fmtMoney(v) : String(v)
}

/** 日期标签：MM-DD */
const short = (d: string): string => (d.length >= 10 ? d.slice(5) : d)
</script>

<template>
  <div class="trend">
    <div v-if="!data.length" class="empty muted">暂无数据</div>
    <template v-else>
      <div class="plot" :style="{ height: height + 'px' }">
        <div class="grid">
          <div v-for="(t, i) in ticks" :key="i" class="grid-line" :style="{ bottom: (t / max) * 100 + '%' }">
            <span>{{ tickText(t) }}</span>
          </div>
          <div class="grid-line base" />
        </div>
        <div class="cols">
          <div v-for="row in data" :key="row.date" class="col">
            <div class="bars">
              <el-tooltip
                v-for="s in series"
                :key="String(s.key)"
                :content="`${row.date} ${s.label}：${display(row, s)}`"
                placement="top"
                :show-after="80"
              >
                <div
                  class="bar"
                  :class="{ zero: !val(row, s.key) }"
                  :style="{
                    height:
                      Math.max(val(row, s.key) ? 4 : 2, (val(row, s.key) / max) * 100) + (val(row, s.key) ? '%' : 'px'),
                    background: s.color,
                  }"
                />
              </el-tooltip>
            </div>
          </div>
        </div>
      </div>
      <div class="labels">
        <div v-for="row in data" :key="row.date" class="lbl">{{ short(row.date) }}</div>
      </div>
    </template>
    <div class="legend">
      <span v-for="s in series" :key="String(s.key)"><i :style="{ background: s.color }" />{{ s.label }}</span>
    </div>
  </div>
</template>

<style scoped>
.plot {
  position: relative;
  padding-left: 42px;
}
.grid {
  position: absolute;
  inset: 0 0 0 42px;
  pointer-events: none;
}
.grid-line {
  position: absolute;
  left: 0;
  right: 0;
  border-top: 1px dashed var(--as-chart-grid);
}
.grid-line span {
  position: absolute;
  left: -42px;
  top: -8px;
  width: 36px;
  text-align: right;
  font-size: 11px;
  font-family: var(--as-font-mono);
  color: var(--el-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}
.grid-line.base {
  bottom: 0;
  border-top: 1px solid var(--as-border);
}
.cols {
  position: relative;
  height: 100%;
  display: flex;
  align-items: stretch;
  gap: 6px;
}
.col {
  flex: 1;
  display: flex;
  min-width: 0;
}
.bars {
  flex: 1;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: 3px;
  padding: 0 4%;
}
.bar {
  width: 100%;
  max-width: 22px;
  border-radius: 4px 4px 0 0;
  transition:
    height 0.3s ease,
    opacity 0.16s ease;
}
.bar:hover:not(.zero) {
  opacity: 0.86;
}
.bar.zero {
  opacity: 0.2;
}
.labels {
  display: flex;
  gap: 6px;
  margin: 8px 0 0 42px;
}
.lbl {
  flex: 1;
  min-width: 0;
  text-align: center;
  font-size: 10.5px;
  font-family: var(--as-font-mono);
  color: var(--el-text-color-placeholder);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.legend {
  display: flex;
  gap: 18px;
  justify-content: center;
  margin-top: 12px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.legend i {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.empty {
  text-align: center;
  padding: 44px 0;
}
</style>
