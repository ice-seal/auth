<script setup lang="ts">
import { onMounted } from 'vue'
import { Refresh } from '@element-plus/icons-vue'
import PageHeader from '@/components/PageHeader.vue'
import Pager from '@/components/Pager.vue'
import BalanceLogTable from '@/components/BalanceLogTable.vue'
import { listBalanceLogs } from '@/api/agent'
import { usePagedList } from '@/composables/usePagedList'
import { useAgentMeStore } from '@/stores/agentMe'
import { fmtMoney } from '@/utils/format'

const meStore = useAgentMeStore()
const { items, total, page, pageSize, loading, load, onPageChange, onSizeChange } = usePagedList(
  listBalanceLogs,
  () => ({}),
)

function refresh(): void {
  load()
  meStore.refresh()
}
onMounted(refresh)
</script>

<template>
  <div>
    <PageHeader title="余额流水" description="我的余额每一次变动：上级充值 / 扣回、制卡扣费、转给下级与撤回。">
      <template #title-extra>
        <el-tag v-if="meStore.me" type="primary" effect="light" round
          >当前余额 ¥{{ fmtMoney(meStore.me.balance) }}</el-tag
        >
      </template>
      <template #actions>
        <el-button :icon="Refresh" :loading="loading" @click="refresh">刷新</el-button>
      </template>
    </PageHeader>

    <section class="data-card">
      <div class="data-card-bar">
        <span class="muted">个人余额变动记录</span>
        <span class="spacer"
          >共 <b class="num">{{ total }}</b> 条流水</span
        >
      </div>
      <BalanceLogTable :logs="items" :loading="loading" :show-agent="false" />
      <div class="data-card-foot">
        <Pager
          :total="total"
          :page="page"
          :page-size="pageSize"
          :page-sizes="[20, 50, 100]"
          @page-change="onPageChange"
          @size-change="onSizeChange"
        />
      </div>
    </section>
  </div>
</template>
