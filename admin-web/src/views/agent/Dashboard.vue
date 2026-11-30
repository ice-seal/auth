<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { Key, Money, Plus, Refresh, Wallet } from '@element-plus/icons-vue'
import PageHeader from '@/components/PageHeader.vue'
import StatCard from '@/components/StatCard.vue'
import TrendChart from '@/components/TrendChart.vue'
import HourlyBars from '@/components/HourlyBars.vue'
import type { TrendSeries } from '@/components/types'
import { getNotices, getStats } from '@/api/agent'
import { ElMessageBox } from 'element-plus'
import { useAgentMeStore } from '@/stores/agentMe'
import type { AgentDashboardStats, AgentNoticeView, AgentTrendPoint } from '@/types'
import { agentStatus, fmtMoney, fmtTime } from '@/utils/format'

const router = useRouter()
const meStore = useAgentMeStore()
const stats = ref<AgentDashboardStats | null>(null)
const loading = ref(false)
/** 代理端公告 */
const notices = ref<AgentNoticeView[]>([])
const NOTICE_TYPE: Record<string, 'info' | 'warning' | 'error'> = { info: 'info', warning: 'warning', popup: 'error' }
async function loadNotices(): Promise<void> {
  try {
    notices.value = await getNotices()
  } catch {
    notices.value = []
  }
  // popup 类公告每次登录后弹一次（按 id 记在 sessionStorage）
  for (const n of notices.value.filter((x) => x.type === 'popup')) {
    let shown = false
    try {
      shown = sessionStorage.getItem(`agent_notice_${n.id}`) === '1'
    } catch {
      /* 隐私模式 */
    }
    if (shown) continue
    try {
      sessionStorage.setItem(`agent_notice_${n.id}`, '1')
    } catch {
      /* 忽略 */
    }
    ElMessageBox.alert(n.content, n.title, { confirmButtonText: '知道了' }).catch(() => undefined)
  }
}

const countSeries: TrendSeries<keyof AgentTrendPoint>[] = [
  { key: 'made', label: '制卡', color: 'var(--as-chart-1)' },
  { key: 'activations', label: '激活', color: 'var(--as-chart-3)' },
]
const moneySeries: TrendSeries<keyof AgentTrendPoint>[] = [
  { key: 'spent', label: '消费（元）', color: 'var(--as-chart-4)', money: true },
]

async function load(): Promise<void> {
  loading.value = true
  try {
    const [s] = await Promise.all([getStats(), meStore.refresh(), loadNotices()])
    stats.value = s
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
    <PageHeader title="概览" description="余额、今日制卡与激活一眼看完；需要补货就直接去制卡。">
      <template #actions>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        <el-button type="primary" :icon="Plus" @click="router.push('/agent/make')">去制卡</el-button>
      </template>
    </PageHeader>

    <div v-if="notices.length" class="notices">
      <el-alert
        v-for="n in notices"
        :key="n.id"
        :title="n.title"
        :type="NOTICE_TYPE[n.type] ?? 'info'"
        :description="n.content"
        show-icon
        :closable="false"
      />
    </div>

    <template v-if="stats">
      <div class="kpi-grid">
        <StatCard
          label="账户余额"
          :value="'¥' + fmtMoney(stats.balance)"
          tone="primary"
          :icon="Wallet"
          to="/agent/balance"
          hint="余额只作制卡配额"
        />
        <StatCard label="今日制卡" :value="stats.today_made" :icon="Plus" to="/agent/cards" hint="含下级制的卡" />
        <StatCard
          label="今日消费"
          :value="'¥' + fmtMoney(stats.today_spent)"
          tone="warning"
          :icon="Money"
          to="/agent/balance"
        />
        <StatCard
          label="今日激活"
          :value="stats.today_activations"
          tone="success"
          :icon="Key"
          to="/agent/cards"
          hint="自己子树的卡"
        />
      </div>

      <div class="grid-2">
        <el-card shadow="never">
          <template #header>
            <div class="panel-head">
              <span class="panel-title">今日逐小时激活</span><span class="muted small">含下级的卡</span>
            </div>
          </template>
          <HourlyBars :data="stats.today_hourly ?? []" color="var(--as-chart-3)" :height="170" />
        </el-card>
        <el-card v-if="meStore.me" shadow="never">
          <template #header>
            <div class="panel-head">
              <span class="panel-title">我的账户</span>
              <router-link to="/agent/account" class="panel-link">账户设置 →</router-link>
            </div>
          </template>
          <div class="me-head">
            <span class="me-avatar">{{
              (meStore.me.nickname || meStore.me.username || '?').slice(0, 1).toUpperCase()
            }}</span>
            <div class="me-id">
              <div class="me-name">{{ meStore.me.nickname || meStore.me.username }}</div>
              <div class="muted small mono">{{ meStore.me.username }} · {{ meStore.me.level }} 级代理</div>
            </div>
            <el-tag :type="agentStatus(meStore.me).type" size="small" effect="light">{{
              agentStatus(meStore.me).label
            }}</el-tag>
          </div>
          <dl class="me">
            <div>
              <dt>下级名额</dt>
              <dd class="num">{{ meStore.me.sub_count }} / {{ meStore.me.max_sub_agents }}</dd>
            </div>
            <div>
              <dt>累计卡密</dt>
              <dd class="num">{{ meStore.me.cards_total }}</dd>
            </div>
            <div>
              <dt>到期时间</dt>
              <dd class="num">{{ meStore.me.expire_at === null ? '永久' : fmtTime(meStore.me.expire_at) }}</dd>
            </div>
            <div>
              <dt>最后登录</dt>
              <dd class="num">{{ fmtTime(meStore.me.last_login_at) }}</dd>
            </div>
          </dl>
        </el-card>
      </div>

      <div class="grid-2 bottom">
        <el-card shadow="never">
          <template #header
            ><div class="panel-head"><span class="panel-title">近期制卡 / 激活</span></div></template
          >
          <TrendChart :data="stats.trend" :series="countSeries" :height="160" />
        </el-card>
        <el-card shadow="never">
          <template #header
            ><div class="panel-head"><span class="panel-title">近期消费</span></div></template
          >
          <TrendChart :data="stats.trend" :series="moneySeries" :height="160" />
        </el-card>
      </div>
    </template>
  </div>
</template>

<style scoped>
.notices {
  display: grid;
  gap: 12px;
  margin-bottom: 20px;
}
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 20px;
  margin-bottom: 20px;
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
}
.panel-link {
  font-size: 12.5px;
  font-weight: 500;
}
.grid-2.bottom {
  margin-bottom: 0;
}
.me-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-bottom: 14px;
  margin-bottom: 14px;
  border-bottom: 1px solid var(--as-border-subtle);
}
.me-avatar {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: var(--as-agent-accent-soft);
  color: var(--as-agent-accent);
  border: 1px solid var(--as-agent-accent-border);
  font-family: var(--as-font-display);
  font-weight: 700;
  font-size: 15px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.me-id {
  min-width: 0;
  flex: 1;
}
.me-name {
  font-weight: 600;
  font-size: 14.5px;
  color: var(--el-text-color-primary);
}
.me {
  margin: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.me > div {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border-subtle);
}
.me dt {
  font-size: 11.5px;
  color: var(--el-text-color-secondary);
}
.me dd {
  margin: 0;
  font-weight: 600;
  font-size: 13.5px;
  color: var(--el-text-color-primary);
}
@media (max-width: 1200px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 600px) {
  .kpi-grid {
    grid-template-columns: 1fr;
  }
  .me {
    grid-template-columns: 1fr;
  }
}
</style>
