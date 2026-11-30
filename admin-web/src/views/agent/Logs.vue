<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElTableColumn } from 'element-plus'
import PageHeader from '@/components/PageHeader.vue'
import FilterBar from '@/components/FilterBar.vue'
import Pager from '@/components/Pager.vue'
import { listLogs, listSubAgents } from '@/api/agent'
import { usePagedList } from '@/composables/usePagedList'
import { useAgentMeStore } from '@/stores/agentMe'
import type { Agent, LogEntry, OperatorType } from '@/types'
import { OPERATOR_TYPE, actionName, fmtTime } from '@/utils/format'

const Col = ElTableColumn<LogEntry>
const meStore = useAgentMeStore()
/** 看谁的操作：'me' 我自己，数字 = 某个下级 */
const who = ref<'me' | number>('me')
const { items, total, page, pageSize, loading, load, search, onPageChange, onSizeChange } = usePagedList(
  listLogs,
  () => (typeof who.value === 'number' ? { agent_id: who.value } : {}),
  50,
)

// 下级代理下拉（树形缩进）
const subAgents = ref<Agent[]>([])
const subAgentsLoading = ref(false)
const agentLabel = (a: Agent): string => (a.nickname ? `${a.nickname} (${a.username})` : a.username)
const whoOptions = computed<{ value: 'me' | number; label: string }[]>(() => {
  const me = meStore.me
  const opts: { value: 'me' | number; label: string }[] = [{ value: 'me', label: '我自己' }]
  if (!me) return opts
  const children = new Map<number, Agent[]>()
  for (const a of subAgents.value) {
    const pid = a.parent_id ?? 0
    const arr = children.get(pid)
    if (arr) arr.push(a)
    else children.set(pid, [a])
  }
  const seen = new Set<number>()
  const walk = (pid: number): void => {
    for (const a of children.get(pid) ?? []) {
      if (seen.has(a.id)) continue
      seen.add(a.id)
      opts.push({ value: a.id, label: '　'.repeat(Math.max(0, a.level - me.level - 1)) + agentLabel(a) })
      walk(a.id)
    }
  }
  walk(me.id)
  for (const a of subAgents.value) if (!seen.has(a.id)) opts.push({ value: a.id, label: agentLabel(a) })
  return opts
})
async function loadSubAgents(): Promise<void> {
  subAgentsLoading.value = true
  try {
    await meStore.ensure()
    subAgents.value = await listSubAgents({ scope: 'all' })
  } catch {
    /* http 层已提示 */
  } finally {
    subAgentsLoading.value = false
  }
}

function operatorTag(
  t: OperatorType | null,
): { label: string; type: 'primary' | 'success' | 'info' | 'warning' | 'danger' } | null {
  return t ? (OPERATOR_TYPE[t] ?? { label: t, type: 'info' }) : null
}

onMounted(() => {
  load()
  loadSubAgents()
})
</script>

<template>
  <div>
    <PageHeader
      title="操作日志"
      description="只显示所选代理自己做的操作（登录、制卡、给下级建号 / 设价 / 转账等）。余额变动请看「余额流水」。"
    />

    <FilterBar>
      <el-form-item label="查看">
        <el-select v-model="who" filterable :loading="subAgentsLoading" style="width: 240px" @change="search()">
          <el-option v-for="o in whoOptions" :key="String(o.value)" :label="o.label" :value="o.value" />
        </el-select>
      </el-form-item>
    </FilterBar>

    <section class="data-card">
      <div class="data-card-bar">
        <span class="muted">代理操作审计记录</span>
        <span class="spacer"
          >共 <b class="num">{{ total }}</b> 条日志</span
        >
      </div>
      <el-table v-loading="loading" :data="items" size="small" empty-text="暂无记录">
        <Col label="时间" width="160">
          <template #default="{ row }: { row: LogEntry }"
            ><span class="num muted">{{ fmtTime(row.created_at) }}</span></template
          >
        </Col>
        <Col label="类型" min-width="130">
          <template #default="{ row }: { row: LogEntry }"
            ><span class="action">{{ actionName(row.action) }}</span></template
          >
        </Col>
        <Col label="操作者" min-width="140">
          <template #default="{ row }: { row: LogEntry }">
            <template v-if="operatorTag(row.operator_type)">
              <el-tag :type="operatorTag(row.operator_type)!.type" size="small" effect="plain">{{
                operatorTag(row.operator_type)!.label
              }}</el-tag>
              {{ row.operator_name ?? '' }}
            </template>
            <span v-else class="muted">-</span>
          </template>
        </Col>
        <Col label="应用" min-width="100">
          <template #default="{ row }: { row: LogEntry }">{{ row.app_id || '-' }}</template>
        </Col>
        <Col label="IP" min-width="120">
          <template #default="{ row }: { row: LogEntry }"
            ><span class="num">{{ row.ip || '-' }}</span></template
          >
        </Col>
        <Col label="详情" min-width="260" show-overflow-tooltip>
          <template #default="{ row }: { row: LogEntry }"
            ><span class="mono muted">{{ row.detail || '' }}</span></template
          >
        </Col>
      </el-table>
      <div class="data-card-foot">
        <Pager
          :total="total"
          :page="page"
          :page-size="pageSize"
          :page-sizes="[50, 100, 200]"
          @page-change="onPageChange"
          @size-change="onSizeChange"
        />
      </div>
    </section>
  </div>
</template>

<style scoped>
.action {
  font-weight: 500;
}
</style>
