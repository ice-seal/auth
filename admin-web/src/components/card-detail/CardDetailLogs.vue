<script setup lang="ts">
import { ElTableColumn } from 'element-plus'
import type { LogEntry, OperatorType } from '@/types'
import { OPERATOR_TYPE, actionName, fmtTime } from '@/utils/format'

/** 卡密详情弹窗「操作记录」页：只管显示，记录的加载、翻页与过期重载都在弹窗里 */
defineProps<{
  logs: LogEntry[]
  total: number
  page: number
  pageSize: number
  loading: boolean
}>()

const emit = defineEmits<{
  /** 翻页（弹窗去加载这一页） */
  'page-change': [page: number]
}>()

const LogCol = ElTableColumn<LogEntry>

function operatorTag(
  t: OperatorType | null,
): { label: string; type: 'primary' | 'success' | 'info' | 'warning' | 'danger' } | null {
  return t ? (OPERATOR_TYPE[t] ?? { label: t, type: 'info' }) : null
}
</script>

<template>
  <div class="sub-table">
    <el-table v-loading="loading" :data="logs" row-key="id" size="small" empty-text="暂无记录">
      <LogCol label="时间" width="150">
        <template #default="{ row }: { row: LogEntry }"
          ><span class="num muted">{{ fmtTime(row.created_at) }}</span></template
        >
      </LogCol>
      <LogCol label="类型" min-width="110">
        <template #default="{ row }: { row: LogEntry }">{{ actionName(row.action) }}</template>
      </LogCol>
      <LogCol label="操作者" min-width="130">
        <template #default="{ row }: { row: LogEntry }">
          <template v-if="operatorTag(row.operator_type)">
            <el-tag :type="operatorTag(row.operator_type)!.type" size="small" effect="plain">{{
              operatorTag(row.operator_type)!.label
            }}</el-tag>
            {{ row.operator_name ?? '' }}
          </template>
          <span v-else class="muted">-</span>
        </template>
      </LogCol>
      <LogCol label="IP" min-width="110">
        <template #default="{ row }: { row: LogEntry }"
          ><span class="num">{{ row.ip || '-' }}</span></template
        >
      </LogCol>
      <LogCol label="详情" min-width="200" show-overflow-tooltip>
        <template #default="{ row }: { row: LogEntry }"
          ><span class="mono muted">{{ row.detail || '' }}</span></template
        >
      </LogCol>
    </el-table>
  </div>
  <div class="log-pager">
    <el-pagination
      small
      background
      layout="total, prev, pager, next"
      :total="total"
      :current-page="page"
      :page-size="pageSize"
      @current-change="emit('page-change', $event)"
    />
  </div>
</template>

<style scoped src="./sub-table.css"></style>
<style scoped>
.log-pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
}
</style>
