<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { ArrowDown, Download, Search } from '@element-plus/icons-vue'
import PageHeader from '@/components/PageHeader.vue'
import FilterBar from '@/components/FilterBar.vue'
import Pager from '@/components/Pager.vue'
import CardTable from '@/components/CardTable.vue'
import CardDetailDialog from '@/components/CardDetailDialog.vue'
import CardTimeFilter from '@/components/CardTimeFilter.vue'
import {
  batchCards,
  exportCards,
  getCardLogs,
  listCards,
  listMyApps,
  listSubAgents,
  rebindCard,
  unbindCardDevice,
} from '@/api/agent'
import { useAgentCaps } from '@/composables/useAgentCaps'
import { usePagedList } from '@/composables/usePagedList'
import { useAgentMeStore } from '@/stores/agentMe'
import type {
  Agent,
  AgentAppOption,
  AgentCap,
  AgentCardAction,
  AgentCardQuery,
  Card,
  CardStatusFilter,
  CardTimeField,
  ListSort,
} from '@/types'
import { CARD_STATUS_OPTIONS } from '@/utils/format'
import { askCardAction, type CardActionParams } from '@/utils/cardActions'
import { confirmAction } from '@/utils/dialogs'
import { activatedOf, cardTimeQuery, queryPositiveInt, queryRange, queryStr, queryTimeField } from '@/utils/cardFilters'
import type { DateRange } from '@/utils/dateRange'

const route = useRoute()
const meStore = useAgentMeStore()
const { has } = useAgentCaps()

const qs = (k: string): string => queryStr(route.query, k)
/** 路由中的生成者 id（正整数），无效时视为未指定 */
const routeOwner = queryPositiveInt(route.query, 'owner_agent_id')

type OwnerFilter = 'me' | 'all' | number

interface CardFilters {
  app_id: string
  card_type_id: number | undefined
  status: CardStatusFilter | ''
  q: string
  batch_id: string
  /** 生成者：'me' 我自己、'all' 我和全部下级、数字 = 某个下级 */
  owner_agent_id: OwnerFilter
  /** 选了某个下级时：含它的全部下级 */
  include_subs: boolean
  time_field: CardTimeField
  /** 日期区间；null = 不限时间 */
  range: DateRange | null
  /** 排除已封禁（销量查询） */
  exclude_banned: boolean
}

// 初始筛选从路由读取（下级代理「查看卡密」等链接预选）
const filters = reactive<CardFilters>({
  app_id: qs('app_id'),
  card_type_id: queryPositiveInt(route.query, 'card_type_id'),
  status: '',
  q: '',
  batch_id: qs('batch_id'),
  owner_agent_id: routeOwner ?? 'me',
  include_subs: routeOwner !== undefined && qs('include_subs') === '1',
  time_field: queryTimeField(route.query),
  range: queryRange(route.query),
  exclude_banned: false,
})
/** 服务端排序（表头点击） */
const sort = ref<ListSort | null>(null)
/** 选了某个下级（而不是我自己 / 全部）时才有「含其下级」 */
const ownerIsSub = computed(() => typeof filters.owner_agent_id === 'number')
/** 当前筛选条件（列表与导出共用，不含分页） */
const buildQuery = (): AgentCardQuery => {
  const q: AgentCardQuery = {
    app_id: filters.app_id,
    status: filters.status,
    q: filters.q.trim(),
    batch_id: filters.batch_id.trim(),
    ...cardTimeQuery(filters.range, filters.time_field),
  }
  if (typeof filters.card_type_id === 'number') q.card_type_id = filters.card_type_id
  if (filters.exclude_banned && filters.status !== 'banned') q.exclude_banned = 1
  if (sort.value) {
    q.sort = sort.value.prop
    q.order = sort.value.order
  }
  if (typeof filters.owner_agent_id === 'number') {
    q.owner_agent_id = filters.owner_agent_id
    if (filters.include_subs) q.include_subs = 1
  } else {
    q.scope = filters.owner_agent_id === 'all' ? 'all' : 'self'
  }
  return q
}
const { items, total, page, pageSize, loading, last, load, search, onPageChange, onSizeChange } = usePagedList(
  listCards,
  buildQuery,
)
/** 当前筛选下已激活的卡数 */
const activated = computed(() => activatedOf(last.value))
function onSortChange(s: ListSort | null): void {
  sort.value = s
  search()
}

const apps = ref<AgentAppOption[]>([])
const appName = (id: string): string => apps.value.find((a) => a.app_id === id)?.name ?? id
/** 卡种下拉：所选应用下我有权限的卡种 */
const filterTypes = computed(() => apps.value.find((a) => a.app_id === filters.app_id)?.card_types ?? [])
// 换应用后原卡种不再适用
watch(
  () => filters.app_id,
  () => {
    filters.card_type_id = undefined
  },
)

// ---------------------------------------------------------------- 导出

const exporting = ref(false)
async function doExport(): Promise<void> {
  exporting.value = true
  try {
    await exportCards(buildQuery())
  } catch {
    /* http 层已提示 */
  } finally {
    exporting.value = false
  }
}

// ---------------------------------------------------------------- 生成者（我自己 + 全部下级）

const subAgents = ref<Agent[]>([])
const subAgentsLoading = ref(false)
const agentLabel = (a: Agent): string => (a.nickname ? `${a.nickname} (${a.username})` : a.username)
/** 按树形（父在前、子在后）排列下级，并按层级缩进 */
const ownerOptions = computed<{ value: OwnerFilter; label: string }[]>(() => {
  const me = meStore.me
  if (!me)
    return [
      { value: 'me', label: '我自己' },
      { value: 'all', label: '全部（含所有下级）' },
    ]
  const children = new Map<number, Agent[]>()
  for (const a of subAgents.value) {
    const pid = a.parent_id ?? 0
    const arr = children.get(pid)
    if (arr) arr.push(a)
    else children.set(pid, [a])
  }
  const opts: { value: OwnerFilter; label: string }[] = [
    { value: 'me', label: '我自己' },
    { value: 'all', label: '全部（含所有下级）' },
  ]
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
  // 兜底：父级不在列表中的下级追加到末尾
  for (const a of subAgents.value) {
    if (!seen.has(a.id))
      opts.push({ value: a.id, label: '　'.repeat(Math.max(0, a.level - me.level - 1)) + agentLabel(a) })
  }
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

onMounted(async () => {
  load()
  loadSubAgents()
  try {
    apps.value = await listMyApps()
  } catch {
    /* http 层已提示 */
  }
})

// ---------------------------------------------------------------- 批量

const selected = ref<Card[]>([])
const tableKey = ref(0)
/** cap：执行该操作需要的能力 */
const ACTIONS: { action: AgentCardAction; label: string; cap?: AgentCap; divided?: boolean }[] = [
  { action: 'ban', label: '封禁', cap: 'ban' },
  { action: 'unban', label: '解封', cap: 'ban' },
  { action: 'unbind', label: '解绑全部设备', cap: 'unbind' },
  { action: 'add_unbinds', label: '增减解绑次数', cap: 'unbind' },
  { action: 'set_note', label: '设置备注' },
  { action: 'freeze', label: '冻结', cap: 'freeze', divided: true },
  { action: 'unfreeze', label: '解冻', cap: 'freeze' },
  { action: 'delete', label: '删除未用卡', cap: 'recycle', divided: true },
]
const visibleActions = computed(() => {
  const list = ACTIONS.filter((a) => !a.cap || has(a.cap))
  // 首项不显示分隔线
  return list.map((a, i) => ({ ...a, divided: i > 0 && a.divided }))
})

async function runAction(action: AgentCardAction, keys: string[]): Promise<boolean> {
  if (!keys.length) {
    ElMessage.warning('请先勾选卡密')
    return false
  }
  let params: CardActionParams | null
  if (action === 'delete') {
    // 只删除未使用的卡（含下级的），不退款
    const ok = await confirmAction(
      `确定删除选中的 ${keys.length} 张卡密中「未使用」的卡？已激活 / 封禁等其他状态的卡会被跳过；删除不可恢复，且不退款。`,
      { danger: true, title: '删除未用卡' },
    )
    params = ok ? {} : null
  } else {
    params = await askCardAction(action, keys.length, { allowFreeze: has('freeze') })
  }
  if (!params) return false
  try {
    const r = await batchCards({
      keys,
      action,
      note: params.note,
      ban_until: params.ban_until,
      unbinds: params.unbinds,
      freeze: params.freeze,
    })
    const skipped = keys.length - r.affected
    const done = action === 'delete' ? `已删除 ${r.affected} 张未使用的卡` : `已处理 ${r.affected} 张`
    ElMessage.success(`${done}${skipped > 0 ? `，跳过 ${skipped} 张` : ''}`)
    selected.value = []
    tableKey.value++
    await load()
    return true
  } catch {
    return false
  }
}

function onBatchCommand(cmd: string | number | object): void {
  runAction(
    cmd as AgentCardAction,
    selected.value.map((c) => c.card_key),
  )
}

// ---------------------------------------------------------------- 详情

const detailVisible = ref(false)
const detailCard = ref<Card | null>(null)
function openDetail(c: Card): void {
  detailCard.value = c
  detailVisible.value = true
}
/** 按卡号重新获取卡密（含下级的卡，详情弹窗操作后刷新用） */
async function fetchCard(cardKey: string): Promise<Card | null> {
  const r = await listCards({ q: cardKey, scope: 'all', page: 1, page_size: 20 })
  return r.items.find((x) => x.card_key === cardKey) ?? null
}
async function detailAction(action: AgentCardAction, c: Card): Promise<void> {
  if (await runAction(action, [c.card_key])) {
    detailCard.value =
      items.value.find((x) => x.card_key === c.card_key) ?? (await fetchCard(c.card_key).catch(() => null))
    if (!detailCard.value) detailVisible.value = false
  }
}
</script>

<template>
  <div>
    <PageHeader
      title="卡密管理"
      description="我和下级制的卡；按应用、卡种、生成者、时间筛选后看「共 N 张，已激活 M 张」，可导出卡号。"
    >
      <template #actions>
        <el-button :icon="Download" :loading="exporting" @click="doExport">导出当前筛选</el-button>
      </template>
    </PageHeader>

    <FilterBar grid>
      <el-form-item label="关键词" style="--span: 4">
        <el-input v-model="filters.q" placeholder="卡号 / 备注 / 机器码 / 登录IP" clearable @keyup.enter="search" />
      </el-form-item>
      <el-form-item label="应用" style="--span: 3">
        <el-select v-model="filters.app_id">
          <el-option label="全部应用" value="" />
          <el-option v-for="a in apps" :key="a.app_id" :label="a.name" :value="a.app_id" />
        </el-select>
      </el-form-item>
      <el-form-item label="卡种" style="--span: 3">
        <el-select
          v-model="filters.card_type_id"
          clearable
          :placeholder="filters.app_id ? '全部卡种' : '先选应用'"
          :no-data-text="filters.app_id ? '该应用没有可用卡种' : '请先选择应用'"
        >
          <el-option v-for="t in filterTypes" :key="t.id" :label="t.name" :value="t.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="状态" style="--span: 2">
        <el-select v-model="filters.status">
          <el-option label="全部状态" value="" />
          <el-option v-for="s in CARD_STATUS_OPTIONS" :key="s.value" :label="s.label" :value="s.value" />
        </el-select>
      </el-form-item>
      <el-form-item label="生成者" style="--span: 3">
        <el-select v-model="filters.owner_agent_id" filterable :loading="subAgentsLoading">
          <el-option v-for="o in ownerOptions" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
      </el-form-item>
      <el-form-item label="批次号" style="--span: 2">
        <el-input v-model="filters.batch_id" placeholder="批次号" clearable @keyup.enter="search" />
      </el-form-item>
      <el-form-item label="时间筛选" style="--span: 7">
        <CardTimeFilter v-model:field="filters.time_field" v-model:range="filters.range" />
      </el-form-item>

      <template #footer>
        <el-checkbox v-model="filters.exclude_banned" :disabled="filters.status === 'banned'"
          >排除已封禁卡密</el-checkbox
        >
        <el-checkbox v-if="ownerIsSub" v-model="filters.include_subs">含其全部下级</el-checkbox>
      </template>
      <template #actions>
        <el-button type="primary" :icon="Search" @click="search">查询</el-button>
      </template>
    </FilterBar>

    <section class="data-card">
      <div class="data-card-bar">
        <el-tag :type="selected.length ? 'primary' : 'info'" size="small" effect="light" round
          >已选 {{ selected.length }} 项</el-tag
        >
        <el-dropdown trigger="click" :disabled="!selected.length" @command="onBatchCommand">
          <el-button size="small" :disabled="!selected.length">
            批量操作<el-icon class="el-icon--right"><ArrowDown /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-for="a in visibleActions" :key="a.action" :command="a.action" :divided="a.divided">{{
                a.label
              }}</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <span class="spacer">
          共 <b class="num">{{ total }}</b> 张<template v-if="activated !== null">
            · 已激活 <b class="num">{{ activated }}</b> 张</template
          >
        </span>
      </div>

      <CardTable
        :key="tableKey"
        :cards="items"
        :loading="loading"
        show-cost
        :app-name="appName"
        :sort="sort"
        @selection-change="(rows) => (selected = rows)"
        @detail="openDetail"
        @sort-change="onSortChange"
      >
        <template #actions="{ row }">
          <el-button size="small" link type="primary" @click="openDetail(row)">详情</el-button>
          <template v-if="has('ban')">
            <el-button
              v-if="row.status === 'banned'"
              size="small"
              link
              type="success"
              :disabled="row.banned_by === 'admin' || row.banned_by === 'client'"
              @click="runAction('unban', [row.card_key])"
              >解封</el-button
            >
            <el-button v-else size="small" link type="danger" @click="runAction('ban', [row.card_key])">封禁</el-button>
          </template>
        </template>
      </CardTable>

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

    <CardDetailDialog
      v-model="detailVisible"
      v-model:card="detailCard"
      :app-name="appName"
      :unbind-device="has('unbind') ? unbindCardDevice : undefined"
      :rebind-card="has('unbind') ? rebindCard : undefined"
      :fetch-card="fetchCard"
      :load-logs="getCardLogs"
      @changed="load"
    >
      <template #footer="{ card }">
        <el-button size="small" @click="detailAction('set_note', card)">备注</el-button>
        <el-button v-if="has('unbind')" size="small" @click="detailAction('unbind', card)">解绑全部设备</el-button>
        <el-button v-if="has('unbind')" size="small" @click="detailAction('add_unbinds', card)">解绑次数</el-button>
        <template v-if="has('ban')">
          <el-tooltip
            v-if="card.status === 'banned' && (card.banned_by === 'admin' || card.banned_by === 'client')"
            :content="
              card.banned_by === 'client' ? '客户端检测到异常自动封禁，只能由平台解封' : '由平台封禁，只能由平台解封'
            "
            placement="top"
          >
            <span><el-button size="small" disabled>解封</el-button></span>
          </el-tooltip>
          <el-button v-else-if="card.status === 'banned'" size="small" @click="detailAction('unban', card)"
            >解封</el-button
          >
          <el-button v-else size="small" type="warning" plain @click="detailAction('ban', card)">封禁</el-button>
        </template>
        <!-- 代理只能解冻自己（或下级）冻结的卡；平台冻结、应用冻结都只能由平台解 -->
        <template v-if="has('freeze')">
          <el-tooltip
            v-if="card.frozen_by === 'card' && card.frozen_op === 'admin'"
            content="由平台冻结，只能由平台解冻"
            placement="top"
          >
            <span><el-button size="small" plain disabled>解冻</el-button></span>
          </el-tooltip>
          <el-button
            v-else-if="card.frozen_by === 'card'"
            size="small"
            type="success"
            plain
            @click="detailAction('unfreeze', card)"
            >解冻</el-button
          >
          <el-tooltip
            v-else-if="card.frozen_by === 'app'"
            content="该卡因应用冻结而冻结，需等待管理员解冻应用"
            placement="top"
          >
            <span><el-button size="small" plain disabled>解冻</el-button></span>
          </el-tooltip>
          <el-button
            v-else-if="card.status !== 'banned'"
            size="small"
            type="warning"
            plain
            @click="detailAction('freeze', card)"
            >冻结</el-button
          >
        </template>
      </template>
    </CardDetailDialog>
  </div>
</template>
