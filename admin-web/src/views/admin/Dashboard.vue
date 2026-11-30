<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElTableColumn } from 'element-plus'
import { Box, Key, Monitor, Money, Refresh, Share, Timer, User } from '@element-plus/icons-vue'
import PageHeader from '@/components/PageHeader.vue'
import StatCard from '@/components/StatCard.vue'
import TrendChart from '@/components/TrendChart.vue'
import HourlyBars from '@/components/HourlyBars.vue'
import type { TrendSeries } from '@/components/types'
import { getStats, listLogs } from '@/api/admin'
import { useAppsStore } from '@/stores/apps'
import type { AdminStats, AdminTrendPoint, LogEntry, OperatorType, PerAppStat } from '@/types'
import { OPERATOR_TYPE, actionName, fmtMoney, fmtTime } from '@/utils/format'

const appsStore = useAppsStore()
const stats = ref<AdminStats | null>(null)
const recent = ref<LogEntry[]>([])
const Col = ElTableColumn<PerAppStat>
const LogCol = ElTableColumn<LogEntry>
const loading = ref(false)

const series: TrendSeries<keyof AdminTrendPoint>[] = [
  { key: 'activations', label: '激活', color: 'var(--as-chart-1)' },
  { key: 'logins', label: '登录', color: 'var(--as-chart-2)' },
  { key: 'made', label: '制卡', color: 'var(--as-chart-3)' },
]

/** 卡密状态分段条 + 真实占比 */
const segments = computed(() => {
  const c = stats.value?.cards
  if (!c) return []
  const total = c.total || 0
  const denom = Math.max(1, total)
  return [
    { key: 'unused', label: '未使用', value: c.unused || 0, color: 'var(--el-color-info-light-3)' },
    { key: 'activated', label: '已激活', value: c.activated || 0, color: 'var(--el-color-success)' },
    { key: 'expired', label: '已到期', value: c.expired || 0, color: 'var(--el-color-warning)' },
    { key: 'banned', label: '已封禁', value: c.banned || 0, color: 'var(--el-color-danger)' },
  ].map((s) => ({ ...s, pct: total ? (s.value / denom) * 100 : 0 }))
})

function appInitial(a: PerAppStat): string {
  const s = (a.name || a.app_id || '?').trim()
  return s.slice(0, 1).toUpperCase()
}

function operatorTag(
  t: OperatorType | null,
): { label: string; type: 'primary' | 'success' | 'info' | 'warning' | 'danger' } | null {
  return t ? (OPERATOR_TYPE[t] ?? { label: t, type: 'info' }) : null
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const [s, logs] = await Promise.all([
      getStats(),
      listLogs({ page: 1, page_size: 8 }).catch(() => null),
      appsStore.load().catch(() => undefined),
    ])
    stats.value = s
    recent.value = logs?.items ?? []
  } catch {
    /* http 层已提示 */
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

<template>
  <div v-loading="loading && !stats">
    <PageHeader title="概览" description="今天的激活与登录、卡密与应用状态一眼看完；数字卡可点击进入对应页面。">
      <template #actions>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      </template>
    </PageHeader>

    <template v-if="stats">
      <div class="kpi-grid">
        <StatCard
          label="当前在线"
          :value="stats.online"
          tone="success"
          :icon="Monitor"
          to="/admin/sessions"
          hint="全部应用合计"
        />
        <StatCard
          label="今日激活"
          :value="stats.today_activations"
          tone="primary"
          :icon="Key"
          to="/admin/cards"
          hint="首次登录激活"
        />
        <StatCard
          label="今日登录"
          :value="stats.today_logins"
          :icon="User"
          to="/admin/logs?scope=all&action=login"
          hint="含重复登录"
        />
        <StatCard
          label="今日代理制卡金额"
          :value="'¥' + fmtMoney(stats.today_agent_sales)"
          tone="warning"
          :icon="Money"
          to="/admin/balance-logs"
          hint="代理按单价扣费"
        />
      </div>

      <!-- 与下方图表和双表对齐同一条 7fr / 5fr 纵向中轴 -->
      <div class="bento-row">
        <section class="panel cards-panel">
          <div class="panel-head">
            <div>
              <span class="panel-title">卡密总览</span>
              <span class="muted small head-sub">全部应用库存状态分布</span>
            </div>
            <router-link to="/admin/cards" class="panel-link">卡密管理 →</router-link>
          </div>

          <div class="cards-total">
            <span class="total-num num">{{ stats.cards.total || 0 }}</span>
            <span class="muted">张卡密</span>
          </div>

          <div class="seg-bar" role="img" aria-label="卡密状态分布">
            <span
              v-for="s in segments"
              :key="s.key"
              :style="{ width: s.pct + '%', background: s.color }"
              :title="`${s.label} ${s.value}`"
            />
          </div>

          <ul class="seg-legend">
            <li v-for="s in segments" :key="s.key">
              <div class="seg-label">
                <i :style="{ background: s.color }" />
                <span class="muted">{{ s.label }}</span>
              </div>
              <div class="seg-val">
                <b class="num">{{ s.value }}</b>
                <span class="seg-pct num">{{ s.pct.toFixed(1) }}%</span>
              </div>
            </li>
          </ul>
        </section>

        <div class="side-stack">
          <StatCard
            layout="row"
            label="应用数"
            :value="stats.apps"
            :icon="Box"
            to="/admin/apps"
            hint="已配置授权应用"
          />
          <StatCard
            layout="row"
            label="代理数"
            :value="stats.agents"
            tone="primary"
            :icon="Share"
            to="/admin/agents"
            hint="全部级别分销代理"
          />
          <StatCard
            layout="row"
            label="试用次数"
            :value="stats.trials || 0"
            :icon="Timer"
            to="/admin/apps"
            hint="按机器码统计"
          />
        </div>
      </div>

      <div class="grid-2">
        <el-card shadow="never">
          <template #header>
            <div class="panel-head">
              <span class="panel-title">今日逐小时激活</span>
              <span class="muted small">以服务器时间为准</span>
            </div>
          </template>
          <HourlyBars :data="stats.today_hourly ?? []" :height="175" />
        </el-card>
        <el-card shadow="never">
          <template #header>
            <div class="panel-head">
              <span class="panel-title">近 7 天趋势</span>
              <span class="muted small">激活 · 登录 · 制卡</span>
            </div>
          </template>
          <TrendChart :data="stats.trend" :series="series" :height="175" />
        </el-card>
      </div>

      <div class="grid-2 bottom">
        <el-card shadow="never" body-style="padding: 0">
          <template #header>
            <div class="panel-head">
              <span class="panel-title">各应用状态</span>
              <router-link to="/admin/apps" class="panel-link">应用管理 →</router-link>
            </div>
          </template>
          <el-table :data="stats.per_app" size="small" class="flat" empty-text="还没有应用，先去「应用管理」创建一个">
            <Col label="应用" min-width="140" show-overflow-tooltip>
              <template #default="{ row }: { row: PerAppStat }">
                <div class="app-row">
                  <span class="app-badge">{{ appInitial(row) }}</span>
                  <span class="app-title">{{ row.name }}</span>
                </div>
              </template>
            </Col>
            <Col label="app_id" min-width="110">
              <template #default="{ row }: { row: PerAppStat }"
                ><span class="mono muted">{{ row.app_id }}</span></template
              >
            </Col>
            <Col prop="cards" label="卡密数" width="90" align="right" class-name="num" />
            <Col label="在线" width="90" align="right">
              <template #default="{ row }: { row: PerAppStat }">
                <span v-if="row.online" class="online-pill num"><i class="dot" />{{ row.online }}</span>
                <span v-else class="muted num">0</span>
              </template>
            </Col>
          </el-table>
        </el-card>
        <el-card shadow="never" body-style="padding: 0">
          <template #header>
            <div class="panel-head">
              <span class="panel-title">最近操作</span>
              <router-link to="/admin/logs?scope=all" class="panel-link">全部日志 →</router-link>
            </div>
          </template>
          <el-table :data="recent" size="small" class="flat" empty-text="还没有操作记录">
            <LogCol label="时间" width="150">
              <template #default="{ row }: { row: LogEntry }"
                ><span class="muted num">{{ fmtTime(row.created_at) }}</span></template
              >
            </LogCol>
            <LogCol label="操作" min-width="150">
              <template #default="{ row }: { row: LogEntry }">
                <span class="op-name">{{ actionName(row.action) }}</span>
                <span v-if="row.app_id" class="muted small"> · {{ appsStore.nameOf(row.app_id) }}</span>
              </template>
            </LogCol>
            <LogCol label="操作者" min-width="126">
              <template #default="{ row }: { row: LogEntry }">
                <template v-if="operatorTag(row.operator_type)">
                  <el-tag :type="operatorTag(row.operator_type)!.type" size="small" effect="light">{{
                    operatorTag(row.operator_type)!.label
                  }}</el-tag>
                  <span class="op-user">{{ row.operator_name ?? '' }}</span>
                </template>
                <span v-else class="muted">-</span>
              </template>
            </LogCol>
            <LogCol label="卡密" min-width="150" show-overflow-tooltip>
              <template #default="{ row }: { row: LogEntry }"
                ><span class="mono muted">{{ row.card_key || '-' }}</span></template
              >
            </LogCol>
          </el-table>
        </el-card>
      </div>
    </template>
    <el-empty v-else-if="!loading" description="暂无数据，点击右上角刷新重试" />
  </div>
</template>

<style scoped>
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 20px;
  margin-bottom: 20px;
}

.bento-row {
  display: grid;
  grid-template-columns: 7fr 5fr;
  gap: 20px;
  margin-bottom: 20px;
  align-items: stretch;
}

.cards-panel {
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.side-stack {
  display: grid;
  grid-template-rows: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.panel-title {
  font-family: var(--as-font-display);
  font-weight: 600;
  font-size: 15px;
  color: var(--el-text-color-primary);
}

.head-sub {
  margin-left: 10px;
}

.panel-link {
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
}

.cards-total {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 14px 0 12px;
}

.total-num {
  font-family: var(--as-font-display);
  font-size: 32px;
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.1;
}

.seg-bar {
  display: flex;
  height: 10px;
  border-radius: 9999px;
  overflow: hidden;
  background: var(--as-bg-subtle);
  gap: 2px;
}

.seg-bar span {
  display: block;
  height: 100%;
  min-width: 0;
  transition: width 0.3s ease;
}

.seg-legend {
  list-style: none;
  margin: 16px 0 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  font-size: 12px;
}

.seg-legend li {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border-subtle);
}

.seg-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.seg-label i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}

.seg-val {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.seg-val b {
  font-family: var(--as-font-display);
  font-size: 16px;
  font-weight: 700;
  color: var(--el-text-color-primary);
}

.seg-pct {
  font-size: 11px;
  color: var(--el-text-color-placeholder);
}

.grid-2.bottom {
  margin-bottom: 0;
}

.flat {
  border: none !important;
  border-radius: 0 0 var(--as-radius) var(--as-radius) !important;
  box-shadow: none !important;
}

.app-row {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.app-badge {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-family: var(--as-font-display);
  font-size: 12px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.app-title {
  font-weight: 600;
  color: var(--el-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
}

.online-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 9999px;
  background: var(--el-color-success-light-9);
  color: var(--el-color-success);
  font-size: 12px;
  font-weight: 600;
}

.op-name {
  font-weight: 500;
  color: var(--el-text-color-primary);
}

.op-user {
  margin-left: 5px;
  font-size: 12.5px;
}

@media (max-width: 1200px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .bento-row {
    grid-template-columns: 1fr;
  }
  .side-stack {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    grid-template-rows: auto;
  }
}

@media (max-width: 760px) {
  .seg-legend {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .side-stack {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 600px) {
  .kpi-grid {
    grid-template-columns: 1fr;
  }
}
</style>
