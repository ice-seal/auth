<script setup lang="ts">
import { ref, watch } from 'vue'
import TrendChart from './TrendChart.vue'
import StatCard from './StatCard.vue'
import type { TrendSeries } from './types'
import type { AgentStatsDetail, AgentTrendPoint } from '@/types'
import { fmtMoney } from '@/utils/format'

/** 代理统计（管理端） */
const props = defineProps<{
  agentName: string
  load: () => Promise<AgentStatsDetail>
}>()

const visible = defineModel<boolean>({ required: true })
const stats = ref<AgentStatsDetail | null>(null)
const loading = ref(false)

const countSeries: TrendSeries<keyof AgentTrendPoint>[] = [
  { key: 'made', label: '制卡', color: 'var(--as-chart-1)' },
  { key: 'activations', label: '激活', color: 'var(--as-chart-3)' },
]
const moneySeries: TrendSeries<keyof AgentTrendPoint>[] = [
  { key: 'spent', label: '消费（元）', color: 'var(--as-chart-4)', money: true },
]

watch(
  visible,
  async (v) => {
    if (!v) return
    stats.value = null
    loading.value = true
    try {
      stats.value = await props.load()
    } catch {
      visible.value = false
    } finally {
      loading.value = false
    }
  },
  { immediate: true },
)
</script>

<template>
  <el-dialog v-model="visible" :title="`代理统计 - ${agentName}`" width="860px" append-to-body>
    <div v-loading="loading" style="min-height: 220px">
      <template v-if="stats">
        <div class="kpi-row">
          <StatCard label="30 天激活" :value="stats.activations_30d" tone="primary" layout="row" />
          <StatCard label="30 天消费" :value="'¥' + fmtMoney(stats.spent_30d)" tone="warning" layout="row" />
        </div>

        <div class="inv-strip">
          <div class="inv-cell">
            <span class="inv-label">卡密总数</span>
            <span class="inv-val num">{{ stats.cards.total }}</span>
          </div>
          <div class="inv-cell">
            <span class="inv-label">未使用</span>
            <span class="inv-val num">{{ stats.cards.unused }}</span>
          </div>
          <div class="inv-cell">
            <span class="inv-label">已激活</span>
            <span class="inv-val num is-success">{{ stats.cards.activated }}</span>
          </div>
          <div class="inv-cell">
            <span class="inv-label">已到期</span>
            <span class="inv-val num is-warning">{{ stats.cards.expired }}</span>
          </div>
          <div class="inv-cell">
            <span class="inv-label">已封禁</span>
            <span class="inv-val num is-danger">{{ stats.cards.banned }}</span>
          </div>
        </div>

        <div class="charts">
          <el-card shadow="never" header="制卡 / 激活趋势"
            ><TrendChart :data="stats.trend" :series="countSeries" :height="156"
          /></el-card>
          <el-card shadow="never" header="消费趋势"
            ><TrendChart :data="stats.trend" :series="moneySeries" :height="156"
          /></el-card>
        </div>
      </template>
    </div>
  </el-dialog>
</template>

<style scoped>
.kpi-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 12px;
}
.inv-strip {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border-subtle);
  border-radius: 10px;
  padding: 12px 0;
  margin-bottom: 14px;
}
.inv-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 0 8px;
}
.inv-cell + .inv-cell {
  border-left: 1px solid var(--as-border-subtle);
}
.inv-label {
  font-size: 11.5px;
  color: var(--el-text-color-secondary);
}
.inv-val {
  font-family: var(--as-font-display);
  font-size: 19px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  line-height: 1.25;
}
.inv-val.is-success {
  color: var(--el-color-success);
}
.inv-val.is-warning {
  color: var(--el-color-warning);
}
.inv-val.is-danger {
  color: var(--el-color-danger);
}
.charts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
@media (max-width: 768px) {
  .kpi-row,
  .charts {
    grid-template-columns: 1fr;
  }
  .inv-strip {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    row-gap: 10px;
  }
  .inv-cell + .inv-cell {
    border-left: none;
  }
}
</style>
