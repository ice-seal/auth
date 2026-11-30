<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { Search } from '@element-plus/icons-vue'
import PageHeader from '@/components/PageHeader.vue'
import FilterBar from '@/components/FilterBar.vue'
import Pager from '@/components/Pager.vue'
import BalanceLogTable from '@/components/BalanceLogTable.vue'
import { listAgents, listBalanceLogs } from '@/api/admin'
import { usePagedList } from '@/composables/usePagedList'
import type { Agent, BalanceLogQuery, BalanceLogType } from '@/types'
import { BALANCE_TYPE } from '@/utils/format'

const route = useRoute()
const initialAgent =
  typeof route.query.agent_id === 'string' && route.query.agent_id ? Number(route.query.agent_id) : null

const filters = reactive<{ agent_id: number | null; type: BalanceLogType | '' }>({ agent_id: initialAgent, type: '' })
const buildQuery = (): BalanceLogQuery => ({ agent_id: filters.agent_id ?? undefined, type: filters.type })
const { items, total, page, pageSize, loading, load, search, onPageChange, onSizeChange } = usePagedList(
  listBalanceLogs,
  buildQuery,
)

const typeOptions = Object.entries(BALANCE_TYPE) as [BalanceLogType, { label: string }][]

const agents = ref<Agent[]>([])
onMounted(async () => {
  load()
  try {
    agents.value = (await listAgents({ page: 1, page_size: 200 })).items
  } catch {
    /* http 层已提示 */
  }
})
</script>

<template>
  <div>
    <PageHeader title="余额流水" description="代理余额的每一次变动：充值 / 扣回、制卡扣费、上下级转账。" />

    <FilterBar>
      <el-form-item label="代理">
        <el-select v-model="filters.agent_id" filterable clearable placeholder="全部代理" style="width: 240px">
          <el-option
            v-for="a in agents"
            :key="a.id"
            :label="`${a.nickname || a.username} (${a.username})`"
            :value="a.id"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="类型">
        <el-select v-model="filters.type" style="width: 140px">
          <el-option label="全部" value="" />
          <el-option v-for="[value, t] in typeOptions" :key="value" :label="t.label" :value="value" />
        </el-select>
      </el-form-item>
      <template #actions>
        <el-button type="primary" :icon="Search" @click="search">查询</el-button>
      </template>
    </FilterBar>

    <section class="data-card">
      <div class="data-card-bar">
        <span class="muted">资金变动明细</span>
        <span class="spacer"
          >共 <b class="num">{{ total }}</b> 条流水</span
        >
      </div>
      <BalanceLogTable :logs="items" :loading="loading" />
      <div class="data-card-foot">
        <Pager
          :total="total"
          :page="page"
          :page-size="pageSize"
          @page-change="onPageChange"
          @size-change="onSizeChange"
        />
      </div>
    </section>
  </div>
</template>
