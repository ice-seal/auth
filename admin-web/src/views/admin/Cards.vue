<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { ArrowDown, Download, Plus, Search, Tickets, Timer } from '@element-plus/icons-vue'
import CurrentAppTag from '@/components/CurrentAppTag.vue'
import PageHeader from '@/components/PageHeader.vue'
import FilterBar from '@/components/FilterBar.vue'
import Pager from '@/components/Pager.vue'
import CardTable from '@/components/CardTable.vue'
import CardDetailDialog from '@/components/CardDetailDialog.vue'
import CardTimeFilter from '@/components/CardTimeFilter.vue'
import KeysResultDialog from '@/components/KeysResultDialog.vue'
import BulkAddTimeDialog from '@/components/cards/BulkAddTimeDialog.vue'
import GenerateCardsDialog from '@/components/cards/GenerateCardsDialog.vue'
import PasteKeysDialog from '@/components/cards/PasteKeysDialog.vue'
import {
  batchCards,
  exportCards,
  listAgents,
  listCardTypes,
  deleteCardData,
  listCardData,
  listCards,
  listLogs,
  setCardData,
  rebindCard,
  unbindCardDevice,
} from '@/api/admin'
import { usePagedList } from '@/composables/usePagedList'
import { useAppScope } from '@/composables/useAppScope'
import { useAppsStore } from '@/stores/apps'
import { useAuthStore } from '@/stores/auth'
import { WRITE_ROLES } from '@/directives/role'
import type {
  AdminCardAction,
  AdminCardQuery,
  Agent,
  Card,
  CardStatusFilter,
  CardTimeField,
  CardType,
  GenerateCardsResult,
  ListSort,
  PageQuery,
} from '@/types'
import { CARD_STATUS_OPTIONS } from '@/utils/format'
import { askCardAction } from '@/utils/cardActions'
import { activatedOf, cardTimeQuery, queryPositiveInt, queryRange, queryStr, queryTimeField } from '@/utils/cardFilters'
import type { DateRange } from '@/utils/dateRange'

const route = useRoute()
const router = useRouter()
const appsStore = useAppsStore()
const auth = useAuthStore()
const canWrite = computed(() => auth.hasRole(WRITE_ROLES))

// ---------------------------------------------------------------- 筛选

type OwnerMode = 'all' | 'admin' | 'agent'
const qs = (k: string): string => queryStr(route.query, k)
/** 路由中的生成者代理 id（正整数；-1 = 仅管理员单独处理） */
const routeOwnerId = queryPositiveInt(route.query, 'owner_agent_id')

interface CardFilters {
  card_type_id: number | undefined
  status: CardStatusFilter | ''
  q: string
  batch_id: string
  owner: OwnerMode
  owner_agent_id: number | null | undefined
  /** 含该代理的全部下级（owner = agent 且选了代理时有效） */
  include_subs: boolean
  time_field: CardTimeField
  /** 日期区间；null = 不限时间 */
  range: DateRange | null
  /** 排除已封禁（销量查询） */
  exclude_banned: boolean
  /** 粘贴的卡密列表（只看这些卡） */
  keys: string[]
}

/** 重置后的筛选条件 */
const blankFilters = (): CardFilters => ({
  card_type_id: undefined,
  status: '',
  q: '',
  batch_id: '',
  owner: 'all',
  owner_agent_id: null,
  include_subs: false,
  time_field: 'created',
  range: null,
  exclude_banned: false,
  keys: [],
})

// 初始筛选从路由读取（代理管理「查看卡密」等链接预选）；应用来自侧边栏当前应用（?app_id= 由 useAppScope 接管）
const filters = reactive<CardFilters>({
  ...blankFilters(),
  card_type_id: queryPositiveInt(route.query, 'card_type_id'),
  batch_id: qs('batch_id'),
  owner: qs('owner_agent_id') === '-1' ? 'admin' : routeOwnerId !== undefined ? 'agent' : 'all',
  owner_agent_id: routeOwnerId ?? null,
  include_subs: routeOwnerId !== undefined && qs('include_subs') === '1',
  time_field: queryTimeField(route.query),
  range: queryRange(route.query),
})
const ownerAgentActive = computed(() => filters.owner === 'agent' && typeof filters.owner_agent_id === 'number')

/** 服务端排序（表头点击） */
const sort = ref<ListSort | null>(null)
/** 当前筛选条件（列表与导出共用，不含分页） */
function buildQuery(): AdminCardQuery {
  const q: AdminCardQuery = {
    app_id: appId.value,
    status: filters.status,
    q: filters.q.trim(),
    batch_id: filters.batch_id.trim(),
    ...cardTimeQuery(filters.range, filters.time_field),
  }
  if (typeof filters.card_type_id === 'number') q.card_type_id = filters.card_type_id
  if (filters.exclude_banned && filters.status !== 'banned') q.exclude_banned = 1
  if (filters.keys.length) q.keys = filters.keys.join(',')
  if (sort.value) {
    q.sort = sort.value.prop
    q.order = sort.value.order
  }
  if (filters.owner === 'admin') q.owner_agent_id = -1
  else if (ownerAgentActive.value) {
    q.owner_agent_id = filters.owner_agent_id as number
    if (filters.include_subs) q.include_subs = 1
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

function resetFilters(): void {
  Object.assign(filters, blankFilters())
  router.replace({ query: {} })
  search()
}

/**
 * 侧边栏切换应用（或首次进入）：卡种下拉随应用重拉。
 * 切换时原卡种筛选不再适用；首次进入时保留路由带进来的 ?card_type_id=。
 * 切换应用必须清空勾选——表格为了跨页勾选开着 reserve-selection，不清的话上一个应用里勾的卡还留在选择里但看不见，
 * 批量删除 / 重置会连它们一起处理（批量接口按卡号全局执行，不带应用）。
 */
function onAppChange(first: boolean): void {
  if (!first) filters.card_type_id = undefined
  selected.value = []
  tableKey.value++
  loadFilterTypes(appId.value)
  search()
}
const { appId, appName } = useAppScope(onAppChange)

// 卡种下拉（随所选应用加载，含已停用的卡种）
const filterTypes = ref<CardType[]>([])
const filterTypesLoading = ref(false)
let filterTypesSeq = 0
async function loadFilterTypes(appId: string): Promise<void> {
  const seq = ++filterTypesSeq
  filterTypes.value = []
  filterTypesLoading.value = false
  if (!appId) return
  filterTypesLoading.value = true
  try {
    const list = await listCardTypes(appId)
    if (seq === filterTypesSeq) filterTypes.value = list
  } catch {
    /* http 层已提示 */
  } finally {
    if (seq === filterTypesSeq) filterTypesLoading.value = false
  }
}
// 代理下拉（「某代理」筛选）
const agents = ref<Agent[]>([])
const agentsLoading = ref(false)
async function loadAgents(): Promise<void> {
  if (agents.value.length || agentsLoading.value) return
  agentsLoading.value = true
  try {
    agents.value = (await listAgents({ page: 1, page_size: 200 })).items
  } catch {
    /* http 层已提示 */
  } finally {
    agentsLoading.value = false
  }
}
watch(
  () => filters.owner,
  (v) => {
    if (v === 'agent') loadAgents()
  },
  { immediate: true },
)

// ---------------------------------------------------------------- 选择 / 批量

const selected = ref<Card[]>([])
const tableKey = ref(0)

const BATCH_ACTIONS: { action: AdminCardAction; label: string; write: boolean; danger?: boolean; divided?: boolean }[] =
  [
    { action: 'ban', label: '封禁', write: false },
    { action: 'unban', label: '解封', write: false },
    { action: 'unbind', label: '解绑全部设备', write: false },
    { action: 'set_note', label: '设置备注', write: false },
    { action: 'freeze', label: '冻结', write: true, divided: true },
    { action: 'unfreeze', label: '解冻', write: true },
    { action: 'add_time', label: '增减时长', write: true, divided: true },
    { action: 'set_devices', label: '设置设备数', write: true },
    { action: 'add_unbinds', label: '增减解绑次数', write: true },
    { action: 'add_points', label: '增减点数', write: true },
    { action: 'reset', label: '重置为未使用', write: true, danger: true },
    { action: 'delete', label: '删除', write: true, danger: true },
  ]

async function runAction(action: AdminCardAction, keys: string[]): Promise<boolean> {
  if (!keys.length) {
    ElMessage.warning('请先勾选卡密')
    return false
  }
  const params = await askCardAction(action, keys.length, { allowFreeze: canWrite.value }) // 只读角色能封禁，但没有冻结权限，不给「解封补时间」
  if (!params) return false
  try {
    const r = await batchCards({ keys, action, ...params })
    ElMessage.success(`已处理 ${r.affected} 张`)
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
    cmd as AdminCardAction,
    selected.value.map((c) => c.card_key),
  )
}

// ---------------------------------------------------------------- 粘贴卡密（只看这些卡，并可对它们整批操作）

const pasteVisible = ref(false)
/** 弹窗（PasteKeysDialog）识别出卡号后调用 */
function applyPaste(keys: string[]): void {
  filters.keys = keys
  pasteVisible.value = false
  search()
}
function clearPaste(): void {
  filters.keys = []
  search()
}
/**
 * 粘贴的卡号里属于当前应用的那些：列表是分页的，这里按「当前应用 + 粘贴卡号」把卡号取全（最多 1000 个，每页 200）。
 * 批量操作只动这些卡。粘贴里属于别的应用的卡号在列表里看不到，也就不能被这里的操作碰到。
 */
const pastedBusy = ref(false)
async function pastedKeysInApp(): Promise<string[]> {
  const app = appId.value
  const out: string[] = []
  for (let p = 1; p <= 10; p++) {
    const r = await listCards({ app_id: app, keys: filters.keys.join(','), page: p, page_size: 200 })
    out.push(...r.items.map((c) => c.card_key))
    if (!r.items.length || out.length >= r.total) break
  }
  if (app !== appId.value) return [] // 取的过程中切了应用
  return out
}
/** 对粘贴的卡密（当前应用里存在的全部，不受分页与其他筛选限制）执行批量操作 */
async function onPastedCommand(cmd: string | number | object): Promise<void> {
  if (pastedBusy.value) return
  pastedBusy.value = true
  let keys: string[]
  try {
    keys = await pastedKeysInApp()
  } catch {
    return /* http 层已提示 */
  } finally {
    pastedBusy.value = false
  }
  if (!keys.length) {
    ElMessage.warning(`粘贴的卡号里没有属于「${appName.value}」的卡`)
    return
  }
  runAction(cmd as AdminCardAction, keys)
}

// ---------------------------------------------------------------- 批量补时（表单与提交在 BulkAddTimeDialog 里）

const addTimeVisible = ref(false)
async function openAddTime(): Promise<void> {
  if (!appId.value) {
    ElMessage.warning('请先创建应用')
    return
  }
  addTimeVisible.value = true
}

// ---------------------------------------------------------------- 详情

const detailVisible = ref(false)
const detailCard = ref<Card | null>(null)
function openDetail(c: Card): void {
  detailCard.value = c
  detailVisible.value = true
}
async function detailAction(action: AdminCardAction, c: Card): Promise<void> {
  if (await runAction(action, [c.card_key])) {
    if (action === 'delete') detailVisible.value = false
    else
      detailCard.value =
        items.value.find((x) => x.card_key === c.card_key) ?? (await fetchCard(c.card_key).catch(() => null))
    if (!detailCard.value) detailVisible.value = false
  }
}
/** 按卡号重新获取卡密（详情弹窗操作后刷新用） */
async function fetchCard(cardKey: string): Promise<Card | null> {
  const r = await listCards({ q: cardKey, page: 1, page_size: 20 })
  return r.items.find((x) => x.card_key === cardKey) ?? null
}
/** 详情弹窗「操作记录」页 */
const loadCardLogs = (cardKey: string, q: PageQuery) => listLogs({ card_key: cardKey, ...q })
function viewLogs(c: Card): void {
  router.push({ path: '/admin/logs', query: { card_key: c.card_key } })
}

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

// ---------------------------------------------------------------- 生成（表单与提交在 GenerateCardsDialog 里）

const genVisible = ref(false)

async function openGenerate(): Promise<void> {
  if (!appId.value) {
    ElMessage.warning('请先创建应用')
    return
  }
  genVisible.value = true
}

const result = ref<GenerateCardsResult | null>(null)
const resultVisible = ref(false)

/** 生成成功：关掉生成弹窗、显示结果，并把列表切到新批次 */
function onGenerated(r: GenerateCardsResult): void {
  genVisible.value = false
  result.value = r
  resultVisible.value = true
  Object.assign(filters, {
    card_type_id: undefined,
    batch_id: r.batch_id,
    q: '',
    status: '',
    owner: 'all',
    owner_agent_id: null,
    include_subs: false,
    range: null,
    exclude_banned: false,
    keys: [], // 粘贴的卡号筛选也清掉，否则查的是「粘贴的卡号 且 新批次」，列表是空的
  })
  search()
}

function downloadResult(): Promise<void> {
  const batch = result.value?.batch_id ?? ''
  return exportCards({ batch_id: batch }, `cards-${batch}.txt`)
}
</script>

<template>
  <div>
    <PageHeader
      title="卡密管理"
      description="当前应用下的卡密；按卡种、生成者、时间筛选后看「共 N 张，已激活 M 张」；点卡号进详情，勾选后可批量操作。"
    >
      <template #title-extra><CurrentAppTag /></template>
      <template #actions>
        <el-button :icon="Tickets" @click="pasteVisible = true">粘贴卡密</el-button>
        <el-button v-role="WRITE_ROLES" :icon="Timer" @click="openAddTime">批量补时</el-button>
        <el-button :icon="Download" :loading="exporting" @click="doExport">导出当前筛选</el-button>
        <el-button v-role="WRITE_ROLES" type="primary" :icon="Plus" @click="openGenerate">生成卡密</el-button>
      </template>
    </PageHeader>

    <FilterBar grid>
      <el-form-item label="关键词" style="--span: 4">
        <el-input v-model="filters.q" placeholder="卡号 / 备注 / 机器码 / 登录IP" clearable @keyup.enter="search" />
      </el-form-item>
      <el-form-item label="卡种" style="--span: 3">
        <el-select
          v-model="filters.card_type_id"
          clearable
          :loading="filterTypesLoading"
          placeholder="全部卡种"
          no-data-text="该应用没有卡种"
        >
          <el-option
            v-for="t in filterTypes"
            :key="t.id"
            :label="t.enabled ? t.name : `${t.name}（已停用）`"
            :value="t.id"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="状态" style="--span: 2">
        <el-select v-model="filters.status">
          <el-option label="全部状态" value="" />
          <el-option v-for="s in CARD_STATUS_OPTIONS" :key="s.value" :label="s.label" :value="s.value" />
        </el-select>
      </el-form-item>
      <el-form-item label="批次号" style="--span: 3">
        <el-input v-model="filters.batch_id" placeholder="按批次号筛选" clearable @keyup.enter="search" />
      </el-form-item>
      <el-form-item label="生成者" style="--span: 5">
        <div class="owner-controls">
          <el-select v-model="filters.owner" class="owner-scope">
            <el-option label="全部生成者" value="all" />
            <el-option label="仅管理员" value="admin" />
            <el-option label="指定代理" value="agent" />
          </el-select>
          <el-select
            v-if="filters.owner === 'agent'"
            v-model="filters.owner_agent_id"
            filterable
            clearable
            :loading="agentsLoading"
            placeholder="选择代理"
            class="owner-agent"
          >
            <el-option
              v-for="a in agents"
              :key="a.id"
              :label="`${a.nickname || a.username} (${a.username})`"
              :value="a.id"
            />
          </el-select>
        </div>
      </el-form-item>
      <el-form-item label="时间筛选" style="--span: 7">
        <CardTimeFilter v-model:field="filters.time_field" v-model:range="filters.range" />
      </el-form-item>

      <template #footer>
        <el-checkbox v-model="filters.exclude_banned" :disabled="filters.status === 'banned'"
          >排除已封禁卡密</el-checkbox
        >
        <el-checkbox v-if="ownerAgentActive" v-model="filters.include_subs">包含该代理全部下级</el-checkbox>
      </template>
      <template #actions>
        <el-button @click="resetFilters">重置</el-button>
        <el-button type="primary" :icon="Search" @click="search">查询</el-button>
      </template>
    </FilterBar>

    <section class="data-card">
      <div v-if="filters.keys.length" class="data-card-banner">
        <el-tag type="warning" closable @close="clearPaste">只看粘贴的 {{ filters.keys.length }} 个卡密</el-tag>
        <el-dropdown trigger="click" @command="onPastedCommand">
          <el-button size="small" :loading="pastedBusy">
            对其中属于当前应用的卡批量操作<el-icon class="el-icon--right"><ArrowDown /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <template v-for="a in BATCH_ACTIONS" :key="a.action">
                <el-dropdown-item v-if="!a.write || canWrite" :command="a.action" :divided="a.divided">
                  <span :class="{ 'money-neg': a.danger }">{{ a.label }}</span>
                </el-dropdown-item>
              </template>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <span class="small muted"
          >当前筛选下找到 {{ total }} 张（不存在或不属于「{{ appName }}」的卡号不显示，也不会被批量操作）</span
        >
      </div>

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
              <template v-for="a in BATCH_ACTIONS" :key="a.action">
                <el-dropdown-item v-if="!a.write || canWrite" :command="a.action" :divided="a.divided">
                  <span :class="{ 'money-neg': a.danger }">{{ a.label }}</span>
                </el-dropdown-item>
              </template>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <span class="spacer">
          {{ appName }} · 共 <b class="num">{{ total }}</b> 张<template v-if="activated !== null">
            · 已激活 <b class="num">{{ activated }}</b> 张</template
          >
        </span>
      </div>

      <CardTable
        :key="tableKey"
        :cards="items"
        :loading="loading"
        show-cost
        :app-name="appsStore.nameOf"
        :sort="sort"
        @selection-change="(rows) => (selected = rows)"
        @detail="openDetail"
        @sort-change="onSortChange"
      >
        <template #actions="{ row }">
          <el-button size="small" link type="primary" @click="openDetail(row)">详情</el-button>
          <el-button
            v-if="row.status === 'banned'"
            size="small"
            link
            type="success"
            @click="runAction('unban', [row.card_key])"
            >解封</el-button
          >
          <el-button v-else size="small" link type="danger" @click="runAction('ban', [row.card_key])">封禁</el-button>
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

    <!-- 详情 -->
    <CardDetailDialog
      v-model="detailVisible"
      v-model:card="detailCard"
      :app-name="appsStore.nameOf"
      :unbind-device="unbindCardDevice"
      :rebind-card="canWrite ? rebindCard : undefined"
      :fetch-card="fetchCard"
      :load-logs="loadCardLogs"
      :load-data="listCardData"
      :save-data="canWrite ? setCardData : undefined"
      :remove-data="canWrite ? deleteCardData : undefined"
      @changed="load"
    >
      <template #footer="{ card }">
        <el-button v-role="WRITE_ROLES" size="small" @click="detailAction('add_time', card)">增减时长</el-button>
        <el-button size="small" @click="detailAction('set_note', card)">备注</el-button>
        <el-button size="small" @click="detailAction('unbind', card)">解绑全部设备</el-button>
        <el-button v-if="card.status === 'banned'" size="small" @click="detailAction('unban', card)">解封</el-button>
        <el-button v-else size="small" type="warning" plain @click="detailAction('ban', card)">封禁</el-button>
        <template v-if="canWrite">
          <el-button v-if="card.frozen_by" size="small" type="success" plain @click="detailAction('unfreeze', card)"
            >解冻</el-button
          >
          <el-button
            v-else-if="card.status !== 'banned'"
            size="small"
            type="warning"
            plain
            @click="detailAction('freeze', card)"
            >冻结</el-button
          >
        </template>
        <el-button v-role="WRITE_ROLES" size="small" @click="detailAction('set_devices', card)">设备数</el-button>
        <el-button v-role="WRITE_ROLES" size="small" @click="detailAction('add_unbinds', card)">解绑次数</el-button>
        <el-button
          v-if="card.points !== null && card.points !== undefined"
          v-role="WRITE_ROLES"
          size="small"
          @click="detailAction('add_points', card)"
          >点数</el-button
        >
        <el-button v-role="WRITE_ROLES" size="small" @click="detailAction('reset', card)">重置</el-button>
        <el-button v-role="WRITE_ROLES" size="small" type="danger" plain @click="detailAction('delete', card)"
          >删除</el-button
        >
        <el-button size="small" link type="primary" @click="viewLogs(card)">查看日志</el-button>
      </template>
    </CardDetailDialog>

    <!-- 生成 -->
    <GenerateCardsDialog v-model="genVisible" :app-id="appId" :app-name="appName" @generated="onGenerated" />

    <KeysResultDialog
      v-if="result"
      v-model="resultVisible"
      :title="`已生成 ${result.keys.length} 张卡密（批次 ${result.batch_id}）`"
      :keys="result.keys"
      :download="downloadResult"
    />

    <!-- 粘贴卡密 -->
    <PasteKeysDialog v-model="pasteVisible" @apply="applyPaste" />

    <!-- 批量补时 -->
    <BulkAddTimeDialog
      v-model="addTimeVisible"
      :app-id="appId"
      :app-name="appName"
      :keys="filters.keys"
      :card-type-id="filters.card_type_id"
      @done="load"
    />
  </div>
</template>

<style scoped>
.owner-controls {
  display: flex;
  gap: 8px;
  width: 100%;
}
.owner-scope {
  flex: 1;
  min-width: 110px;
}
.owner-agent {
  flex: 1.4;
  min-width: 140px;
}
</style>
