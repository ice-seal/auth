<script setup lang="ts">
import { computed } from 'vue'

/** 当天逐小时柱状图（24 根柱子，纯 CSS Grid）；峰值高饱和突出，其余柔和灰蓝 */
const props = withDefaults(
  defineProps<{
    /** 长度 24，下标 = 小时 */
    data: number[]
    label?: string
    height?: number
    /** 主强调色，可用 var(--…) */
    color?: string
  }>(),
  { label: '激活', height: 170, color: 'var(--as-chart-1)' },
)

const hours = computed(() => Array.from({ length: 24 }, (_, h) => props.data[h] ?? 0))
const max = computed(() => Math.max(1, ...hours.value))
const total = computed(() => hours.value.reduce((a, b) => a + b, 0))
const peak = computed(() => {
  let idx = -1
  let v = 0
  hours.value.forEach((n, h) => {
    if (n > v) {
      v = n
      idx = h
    }
  })
  return idx
})
const nowHour = new Date().getHours()
const hh = (h: number): string => String(h).padStart(2, '0')
const AXIS = [0, 4, 8, 12, 16, 20]
const ticks = computed(() => (max.value <= 1 ? [1] : [max.value, Math.round(max.value / 2)]))
</script>

<template>
  <div class="hourly">
    <div class="plot" :style="{ height: height + 'px' }">
      <div class="grid">
        <div v-for="t in ticks" :key="t" class="grid-line" :style="{ bottom: (t / max) * 100 + '%' }">
          <span>{{ t }}</span>
        </div>
        <div class="grid-line base" />
      </div>
      <div class="bars">
        <el-tooltip
          v-for="(v, h) in hours"
          :key="h"
          :content="`${hh(h)}:00 - ${hh(h)}:59 ${label} ${v}`"
          placement="top"
          :show-after="80"
        >
          <div class="col" :class="{ now: h === nowHour, future: h > nowHour }">
            <div
              class="bar"
              :class="{ zero: !v, peak: h === peak && v > 0, active: h === nowHour && v > 0 }"
              :style="{
                height: Math.max(v ? 4 : 2, (v / max) * 100) + (v ? '%' : 'px'),
                '--bar-color': color,
              }"
            />
          </div>
        </el-tooltip>
      </div>
    </div>
    <div class="axis">
      <span v-for="h in AXIS" :key="h" :style="{ gridColumn: h + 1 }">{{ hh(h) }}:00</span>
    </div>
    <div class="sum">
      <span class="sum-pill"
        >今日合计 <b class="num">{{ total }}</b></span
      >
      <span v-if="peak >= 0" class="sum-pill peak-pill"
        >峰值 <b class="num">{{ hh(peak) }}:00 ({{ hours[peak] }})</b></span
      >
      <span class="muted">当前 {{ hh(nowHour) }}:00</span>
    </div>
  </div>
</template>

<style scoped>
.plot {
  position: relative;
  padding-left: 30px;
}
.grid {
  position: absolute;
  inset: 0 0 0 30px;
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
  left: -30px;
  top: -8px;
  width: 24px;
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
.bars {
  position: relative;
  height: 100%;
  display: grid;
  grid-template-columns: repeat(24, minmax(0, 1fr));
  gap: 5px;
  align-items: stretch;
}
.col {
  display: flex;
  align-items: flex-end;
  min-width: 0;
  border-radius: 5px 5px 0 0;
  padding: 0 1px;
}
.col.now {
  background: linear-gradient(to top, var(--el-color-primary-light-9), transparent 85%);
}
.bar {
  width: 100%;
  border-radius: 4px 4px 0 0;
  background: color-mix(in srgb, var(--bar-color) 42%, var(--as-bg-subtle));
  transition:
    height 0.3s ease,
    background-color 0.16s ease,
    opacity 0.16s ease;
}
.col:hover .bar:not(.zero) {
  background: var(--bar-color);
}
.bar.peak,
.bar.active {
  background: var(--bar-color);
}
.bar.zero {
  background: var(--as-border);
  opacity: 0.5;
}
.col.future .bar.zero {
  opacity: 0.25;
}
.axis {
  display: grid;
  grid-template-columns: repeat(24, minmax(0, 1fr));
  gap: 5px;
  margin: 8px 0 0 30px;
  font-size: 11px;
  font-family: var(--as-font-mono);
  color: var(--el-text-color-placeholder);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.sum {
  margin-top: 12px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--el-text-color-regular);
}
.sum-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 9999px;
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border-subtle);
}
.peak-pill {
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary-light-7);
  color: var(--el-color-primary);
}
.sum b {
  font-weight: 600;
}
</style>
