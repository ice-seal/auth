<script setup lang="ts">
import { ElTableColumn } from 'element-plus'
import type { BalanceLog } from '@/types'
import { BALANCE_TYPE, OPERATOR_TYPE, fmtMoney, fmtSignedMoney, fmtTime } from '@/utils/format'

/** 余额流水表格（管理端 / 代理端共用） */
withDefaults(defineProps<{ logs: BalanceLog[]; loading?: boolean; showAgent?: boolean }>(), {
  loading: false,
  showAgent: true,
})

const Col = ElTableColumn<BalanceLog>
</script>

<template>
  <el-table v-loading="loading" :data="logs" size="small" empty-text="暂无流水">
    <Col label="时间" min-width="150">
      <template #default="{ row }: { row: BalanceLog }"
        ><span class="num muted">{{ fmtTime(row.created_at) }}</span></template
      >
    </Col>
    <Col v-if="showAgent" label="代理" min-width="110" show-overflow-tooltip>
      <template #default="{ row }: { row: BalanceLog }"
        >{{ row.agent_name }} <span class="muted">#{{ row.agent_id }}</span></template
      >
    </Col>
    <Col label="类型" width="110">
      <template #default="{ row }: { row: BalanceLog }">
        <el-tag :type="BALANCE_TYPE[row.type]?.type ?? 'info'" size="small">{{
          BALANCE_TYPE[row.type]?.label ?? row.type
        }}</el-tag>
      </template>
    </Col>
    <Col label="金额" width="110" align="right">
      <template #default="{ row }: { row: BalanceLog }">
        <span :class="row.amount >= 0 ? 'money-pos' : 'money-neg'">{{ fmtSignedMoney(row.amount) }}</span>
      </template>
    </Col>
    <Col label="变动前" width="100" align="right">
      <template #default="{ row }: { row: BalanceLog }"
        ><span class="muted num">{{ fmtMoney(row.balance_before) }}</span></template
      >
    </Col>
    <Col label="变动后" width="100" align="right">
      <template #default="{ row }: { row: BalanceLog }"
        ><span class="num">{{ fmtMoney(row.balance_after) }}</span></template
      >
    </Col>
    <Col label="操作人" min-width="120">
      <template #default="{ row }: { row: BalanceLog }">
        <template v-if="row.operator_name === '平台'">平台</template>
        <template v-else>
          <el-tag :type="OPERATOR_TYPE[row.operator_type]?.type ?? 'info'" size="small" effect="plain">
            {{ OPERATOR_TYPE[row.operator_type]?.label ?? row.operator_type }}
          </el-tag>
          {{ row.operator_name ?? '' }}
        </template>
      </template>
    </Col>
    <Col label="关联" min-width="140" show-overflow-tooltip>
      <template #default="{ row }: { row: BalanceLog }"
        ><span class="mono">{{ row.ref || '-' }}</span></template
      >
    </Col>
    <Col prop="note" label="备注" min-width="140" show-overflow-tooltip />
  </el-table>
</template>
