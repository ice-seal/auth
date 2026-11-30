<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { ElMessage, ElTableColumn } from 'element-plus'
import { CopyDocument, Search } from '@element-plus/icons-vue'
import Pager from './Pager.vue'
import { listTrials, resetTrial } from '@/api/admin'
import { usePagedList } from '@/composables/usePagedList'
import { useAuthStore } from '@/stores/auth'
import { WRITE_ROLES } from '@/directives/role'
import type { App, PageQuery, TrialQuery, TrialRecord, TrialStatus } from '@/types'
import { fmtTime, type Labeled } from '@/utils/format'
import { copyText } from '@/utils/clipboard'
import { confirmAction } from '@/utils/dialogs'

/** 某个应用的试用记录（按机器码，不生成卡密），可重置试用 */
const props = defineProps<{ modelValue: boolean; app: App | null }>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean]; changed: [] }>()

const auth = useAuthStore()
const canWrite = computed(() => auth.hasRole(WRITE_ROLES))
const Col = ElTableColumn<TrialRecord>

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v),
})

const TRIAL_STATUS: Record<TrialStatus, Labeled> = {
  trialing: { label: '试用中', type: 'primary' },
  expired: { label: '已到期', type: 'info' },
  blacklisted: { label: '已拉黑', type: 'danger' },
}
const STATUS_OPTIONS = (Object.keys(TRIAL_STATUS) as TrialStatus[]).map((value) => ({
  value,
  label: TRIAL_STATUS[value].label,
}))

const filters = reactive<{ q: string; status: TrialStatus | '' }>({ q: '', status: '' })

function buildQuery(): TrialQuery {
  return { q: filters.q.trim(), status: filters.status }
}

const { items, total, page, pageSize, loading, load, search, onPageChange, onSizeChange } = usePagedList(
  (q: TrialQuery & PageQuery) => listTrials(props.app?.app_id ?? '', q),
  buildQuery,
)

watch(
  () => [props.modelValue, props.app?.app_id] as const,
  ([open, appId]) => {
    if (!open || !appId) return
    filters.q = ''
    filters.status = ''
    items.value = []
    total.value = 0
    search()
  },
  { immediate: true },
)

async function reset(row: TrialRecord): Promise<void> {
  const ok = await confirmAction(
    `机器码 ${row.hwid}：该机器码的试用记录将被删除，可以重新试用；正在试用的会话会被踢下线。`,
    { title: '重置试用', danger: true },
  )
  if (!ok) return
  try {
    const r = await resetTrial(row.id)
    ElMessage.success(r?.kicked ? `已重置，${r.kicked} 个在线试用会话已下线` : '已重置')
    await load()
    emit('changed')
  } catch {
    /* http 层已提示 */
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="试用记录" width="900px">
    <div v-if="app" class="dialog-ctx">
      <span class="dialog-ctx-label">所属应用</span>
      <span class="fixed-app">{{ app.name }}</span>
      <span class="muted mono small">{{ app.app_id }}</span>
    </div>

    <div class="trial-bar">
      <el-input v-model="filters.q" placeholder="搜索机器码" clearable style="width: 240px" @keyup.enter="search" />
      <el-select v-model="filters.status" style="width: 130px" @change="search">
        <el-option value="" label="全部状态" />
        <el-option v-for="s in STATUS_OPTIONS" :key="s.value" :label="s.label" :value="s.value" />
      </el-select>
      <el-button type="primary" :icon="Search" @click="search">查询</el-button>
      <span class="spacer muted small"
        >共 <b class="num">{{ total }}</b> 条记录</span
      >
    </div>

    <section class="data-card">
      <el-table v-loading="loading" :data="items" size="small" empty-text="暂无试用记录">
        <Col label="机器码" min-width="170">
          <template #default="{ row }: { row: TrialRecord }">
            <span class="mono hwid">{{ row.hwid }}</span>
            <el-tooltip content="复制机器码" placement="top"
              ><el-button link size="small" :icon="CopyDocument" @click="copyText(row.hwid)"
                ><span class="sr-only">复制机器码</span></el-button
              ></el-tooltip
            >
          </template>
        </Col>
        <Col label="开始时间" width="150">
          <template #default="{ row }: { row: TrialRecord }"
            ><span class="num muted">{{ fmtTime(row.created_at) }}</span></template
          >
        </Col>
        <Col label="到期时间" width="150">
          <template #default="{ row }: { row: TrialRecord }"
            ><span class="num">{{ fmtTime(row.expire_at) }}</span></template
          >
        </Col>
        <Col label="状态" width="120" align="center">
          <template #default="{ row }: { row: TrialRecord }">
            <el-tag :type="TRIAL_STATUS[row.status]?.type ?? 'info'" size="small">{{
              TRIAL_STATUS[row.status]?.label ?? row.status
            }}</el-tag>
            <el-tag v-if="row.online" type="success" size="small" effect="plain" class="online-tag">在线</el-tag>
          </template>
        </Col>
        <Col label="最近登录" width="150">
          <template #default="{ row }: { row: TrialRecord }">
            <div class="num">{{ fmtTime(row.last_login_at) }}</div>
            <div v-if="row.last_ip" class="muted mono small">{{ row.last_ip }}</div>
          </template>
        </Col>
        <Col prop="login_count" label="登录次数" width="76" align="center" class-name="num" />
        <Col v-if="canWrite" label="操作" width="84" align="center" fixed="right">
          <template #default="{ row }: { row: TrialRecord }">
            <el-button size="small" link type="danger" @click="reset(row)">重置试用</el-button>
          </template>
        </Col>
      </el-table>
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
  </el-dialog>
</template>

<style scoped>
.trial-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.trial-bar .spacer {
  margin-left: auto;
}
.hwid {
  word-break: break-all;
}
.online-tag {
  margin-left: 4px;
}
</style>
