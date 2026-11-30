<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElTableColumn } from 'element-plus'
import { Download, Search } from '@element-plus/icons-vue'
import CurrentAppTag from '@/components/CurrentAppTag.vue'
import PageHeader from '@/components/PageHeader.vue'
import FilterBar from '@/components/FilterBar.vue'
import Pager from '@/components/Pager.vue'
import { exportLogs, listLogs } from '@/api/admin'
import { usePagedList } from '@/composables/usePagedList'
import { useAppScope } from '@/composables/useAppScope'
import { useAppsStore } from '@/stores/apps'
import type { LogEntry, LogQuery, OperatorType } from '@/types'
import { ACTION_NAME, OPERATOR_TYPE, actionName, fmtTime } from '@/utils/format'
import { useIpGeo } from '@/composables/useIpGeo'

const route = useRoute()
const appsStore = useAppsStore()
const Col = ElTableColumn<LogEntry>

/**
 * 范围：本应用（侧边栏当前应用）/ 无应用（管理员与代理登录、账号与代理操作、代理端公告等不属于任何应用的记录）/ 全部。
 * 只按当前应用查时，无应用的审计记录在界面上查不到，所以单独给一档（接口约定 app_id=*）。
 */
type Scope = 'app' | 'none' | 'all'
const NO_APP = '*'
const qScope = route.query.scope
const filters = reactive<{ scope: Scope; card_key: string; action: string; operator_type: OperatorType | '' }>({
  scope: qScope === 'all' || qScope === 'none' ? qScope : 'app',
  card_key: typeof route.query.card_key === 'string' ? route.query.card_key : '',
  action: typeof route.query.action === 'string' ? route.query.action : '',
  operator_type: '',
})
const buildQuery = (): LogQuery => ({
  app_id: filters.scope === 'all' ? '' : filters.scope === 'none' ? NO_APP : appId.value,
  card_key: filters.card_key.trim(),
  action: filters.action,
  operator_type: filters.operator_type,
})
const { items, total, page, pageSize, loading, search, onPageChange, onSizeChange } = usePagedList(
  listLogs,
  buildQuery,
  50,
)
/** 「本应用」跟随侧边栏当前应用；切换应用回到第一页重新查询 */
const { appId } = useAppScope(() => search())
function setScope(v: unknown): void {
  filters.scope = v === 'all' || v === 'none' ? v : 'app'
  search()
}
/** IP 归属地 */
const geo = useIpGeo()
watch(items, (rows) => geo.want(rows.map((r) => r.ip)), { immediate: true })

const actionOptions = Object.entries(ACTION_NAME)
const operatorOptions = Object.entries(OPERATOR_TYPE) as [OperatorType, { label: string }][]

function operatorTag(
  t: OperatorType | null,
): { label: string; type: 'primary' | 'success' | 'info' | 'warning' | 'danger' } | null {
  return t ? (OPERATOR_TYPE[t] ?? { label: t, type: 'info' }) : null
}

function reset(): void {
  Object.assign(filters, { scope: 'app', card_key: '', action: '', operator_type: '' })
  search()
}

/** 导出当前筛选条件下的日志（服务端生成 CSV，最多 10 万行） */
const EXPORT_MAX = 100_000
const exporting = ref(false)
async function exportCsv(): Promise<void> {
  if (exporting.value) return
  exporting.value = true
  try {
    if (total.value > EXPORT_MAX)
      ElMessage.warning(`符合条件的有 ${total.value} 条，只导出最新的 ${EXPORT_MAX} 条；需要更早的请缩小筛选范围`)
    await exportLogs(buildQuery())
  } catch {
    /* http 层已提示 */
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <div>
    <PageHeader
      title="操作日志"
      description="客户端登录 / 激活 / 解绑、管理员与代理的每一次改动。默认看当前应用；管理员 / 代理登录、账号与代理操作这类不属于任何应用的记录在「无应用」里，「全部」是所有应用加无应用。"
    >
      <template #title-extra><CurrentAppTag /></template>
    </PageHeader>

    <FilterBar grid>
      <el-form-item label="日志范围" style="--span: 3">
        <el-radio-group :model-value="filters.scope" @update:model-value="setScope">
          <el-radio-button value="app">本应用</el-radio-button>
          <el-radio-button value="none">无应用</el-radio-button>
          <el-radio-button value="all">全部</el-radio-button>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="卡密" style="--span: 3">
        <el-input v-model="filters.card_key" placeholder="按卡密检索" clearable @keyup.enter="search" />
      </el-form-item>
      <el-form-item label="操作类型" style="--span: 3">
        <el-select v-model="filters.action" filterable allow-create clearable placeholder="全部类型">
          <el-option label="全部类型" value="" />
          <el-option v-for="[value, label] in actionOptions" :key="value" :label="label" :value="value" />
        </el-select>
      </el-form-item>
      <el-form-item label="操作者" style="--span: 3">
        <el-select v-model="filters.operator_type">
          <el-option label="全部操作者" value="" />
          <el-option v-for="[value, t] in operatorOptions" :key="value" :label="t.label" :value="value" />
        </el-select>
      </el-form-item>
      <template #footer>
        <span class="small muted"
          >共 <b class="num">{{ total }}</b> 条记录</span
        >
      </template>
      <template #actions>
        <el-button @click="reset">重置</el-button>
        <el-button :icon="Download" :loading="exporting" :disabled="!total" @click="exportCsv">导出 CSV</el-button>
        <el-button type="primary" :icon="Search" @click="search">查询</el-button>
      </template>
    </FilterBar>

    <section class="data-card">
      <el-table v-loading="loading" :data="items" size="small" empty-text="没有符合条件的日志">
        <Col label="时间" width="148">
          <template #default="{ row }: { row: LogEntry }"
            ><span class="num muted">{{ fmtTime(row.created_at) }}</span></template
          >
        </Col>
        <Col label="类型" min-width="108">
          <template #default="{ row }: { row: LogEntry }"
            ><span class="action">{{ actionName(row.action) }}</span></template
          >
        </Col>
        <Col label="操作者" min-width="124">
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
        <Col label="应用" min-width="96" show-overflow-tooltip>
          <template #default="{ row }: { row: LogEntry }">{{
            row.app_id ? appsStore.nameOf(row.app_id) : '-'
          }}</template>
        </Col>
        <Col label="卡密" min-width="148" show-overflow-tooltip>
          <template #default="{ row }: { row: LogEntry }"
            ><span class="mono">{{ row.card_key || '-' }}</span></template
          >
        </Col>
        <Col label="IP" width="118">
          <template #default="{ row }: { row: LogEntry }">
            <span class="num">{{ row.ip || '-' }}</span>
            <div v-if="geo.enabled.value && geo.geoOf(row.ip)" class="muted">{{ geo.geoOf(row.ip) }}</div>
          </template>
        </Col>
        <Col label="详情" min-width="170" show-overflow-tooltip>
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
