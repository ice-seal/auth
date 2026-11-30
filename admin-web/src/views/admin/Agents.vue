<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElTableColumn } from 'element-plus'
import { ArrowDown, Plus, Refresh, Search } from '@element-plus/icons-vue'
import PageHeader from '@/components/PageHeader.vue'
import FilterBar from '@/components/FilterBar.vue'
import Pager from '@/components/Pager.vue'
import AgentFormDialog from '@/components/AgentFormDialog.vue'
import AgentPermsDialog from '@/components/AgentPermsDialog.vue'
import AgentStatsDialog from '@/components/AgentStatsDialog.vue'
import BalanceDialog from '@/components/BalanceDialog.vue'
import type { AgentFormData, PermAppOption } from '@/components/types'
import {
  adjustAgentBalance,
  createAgent,
  deleteAgent,
  getAgentPerms,
  getAgentStats,
  getAgentTree,
  listAgents,
  listCardTypes,
  recycleAgentCards,
  resetAgentPassword,
  setAgentPerms,
  updateAgent,
} from '@/api/admin'
import { usePagedList } from '@/composables/usePagedList'
import { useAppsStore } from '@/stores/apps'
import { useAuthStore } from '@/stores/auth'
import { WRITE_ROLES } from '@/directives/role'
import type {
  Agent,
  AgentEditableStatus,
  AgentPermInput,
  AgentQuery,
  AgentStatus,
  AgentTreeNode,
  ListSort,
} from '@/types'
import { AGENT_CAPS, agentStatus, capLabels, fmtMoney, fmtTime } from '@/utils/format'
import { confirmAction, promptNewPassword } from '@/utils/dialogs'

const router = useRouter()
const appsStore = useAppsStore()
const auth = useAuthStore()
const canWrite = computed(() => auth.hasRole(WRITE_ROLES))
const Col = ElTableColumn<Agent>

// ---------------------------------------------------------------- 列表 / 树

const mode = ref<'list' | 'tree'>('list')
const filters = reactive<{ q: string; status: AgentStatus | ''; parent: string }>({ q: '', status: '', parent: '' })
/** 服务端排序（仅列表模式） */
const sort = ref<ListSort | null>(null)
const sortable = computed(() => (mode.value === 'list' ? ('custom' as const) : false))
function onSortChange(e: { prop?: string | null; order: 'ascending' | 'descending' | null }): void {
  sort.value = e.prop && e.order ? { prop: e.prop, order: e.order === 'ascending' ? 'asc' : 'desc' } : null
  if (mode.value === 'list') list.search()
}
const buildQuery = (): AgentQuery => ({
  q: filters.q.trim(),
  status: filters.status,
  parent_id: filters.parent === '' ? undefined : Number(filters.parent),
  sort: sort.value?.prop,
  order: sort.value?.order,
})
const list = usePagedList(listAgents, buildQuery)
const { items, total, page, pageSize, onPageChange, onSizeChange } = list

const tree = ref<AgentTreeNode[]>([])
const treeLoading = ref(false)
async function loadTree(): Promise<void> {
  treeLoading.value = true
  try {
    tree.value = await getAgentTree()
  } catch {
    tree.value = []
  } finally {
    treeLoading.value = false
  }
}

/** 全部代理（上级下拉用） */
const allAgents = ref<Agent[]>([])
async function loadAllAgents(): Promise<void> {
  try {
    allAgents.value = (await listAgents({ page: 1, page_size: 200 })).items
  } catch {
    /* http 层已提示 */
  }
}

const tableData = computed<Agent[]>(() => (mode.value === 'tree' ? tree.value : items.value))
const tableLoading = computed(() => (mode.value === 'tree' ? treeLoading.value : list.loading.value))

function refresh(): void {
  if (mode.value === 'tree') loadTree()
  else list.load()
  loadAllAgents()
}

function onModeChange(v: string | number | boolean | undefined): void {
  mode.value = v === 'tree' ? 'tree' : 'list'
  if (mode.value === 'tree') loadTree()
  else list.load()
}

onMounted(() => {
  list.load()
  loadAllAgents()
})

const displayName = (a: Agent): string => (a.nickname ? `${a.nickname} (${a.username})` : a.username)

// ---------------------------------------------------------------- 新建 / 编辑

const formVisible = ref(false)
const formAgent = ref<Agent | null>(null)
function openForm(a?: Agent): void {
  formAgent.value = a ?? null
  formVisible.value = true
}
async function submitForm(d: AgentFormData): Promise<void> {
  if (formAgent.value) {
    await updateAgent(formAgent.value.id, {
      nickname: d.nickname,
      max_sub_agents: d.max_sub_agents,
      expire_at: d.expire_at === null ? null : Number(d.expire_at),
      note: d.note,
      caps: d.caps ?? undefined,
    })
  } else {
    await createAgent({
      username: d.username,
      password: d.password,
      nickname: d.nickname,
      parent_id: d.parent_id ?? undefined,
      max_sub_agents: d.max_sub_agents,
      expire_at: d.expire_at === null ? null : Number(d.expire_at),
      note: d.note || undefined,
      caps: d.caps ?? undefined,
      initial_balance: d.initial_balance ? d.initial_balance : undefined,
      perms: d.perms ?? undefined,
    })
  }
  ElMessage.success('已保存')
  refresh()
}

// ---------------------------------------------------------------- 余额

const balanceVisible = ref(false)
const current = ref<Agent | null>(null)
function openBalance(a: Agent): void {
  current.value = a
  balanceVisible.value = true
}
async function submitBalance(amount: number, note: string): Promise<void> {
  if (!current.value) return
  const r = await adjustAgentBalance(current.value.id, { amount, note: note || undefined })
  ElMessage.success(`操作成功，当前余额 ¥${fmtMoney(r.balance)}`)
  refresh()
}

// ---------------------------------------------------------------- 权限

const permsVisible = ref(false)
function openPerms(a: Agent): void {
  current.value = a
  permsVisible.value = true
}
async function loadPermOptions(): Promise<PermAppOption[]> {
  const apps = await appsStore.load(true)
  const types = await Promise.all(apps.map((a) => listCardTypes(a.app_id)))
  return apps.map((a, i) => ({
    app_id: a.app_id,
    name: a.name,
    card_types: (types[i] ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      duration_seconds: t.duration_seconds,
      base_price: t.price,
      prefix: t.prefix,
      disabled: !t.agent_allowed || !t.enabled,
    })),
  }))
}
const loadPerms = () => getAgentPerms(current.value!.id)
const savePerms = async (perms: AgentPermInput[]): Promise<void> => {
  await setAgentPerms(current.value!.id, perms)
}

// ---------------------------------------------------------------- 统计

const statsVisible = ref(false)
function openStats(a: Agent): void {
  current.value = a
  statsVisible.value = true
}
const loadStats = () => getAgentStats(current.value!.id)

// ---------------------------------------------------------------- 查看卡密

/** 该代理及其全部下级生成的卡（卡密按卡种 / 生成者 / 时间筛选在卡密管理中完成） */
function openCards(a: Agent): void {
  router.push({ path: '/admin/cards', query: { owner_agent_id: String(a.id), include_subs: '1' } })
}

// ---------------------------------------------------------------- 其他操作

async function resetPassword(a: Agent): Promise<void> {
  const pwd = await promptNewPassword(displayName(a))
  if (pwd === null) return
  try {
    await resetAgentPassword(a.id, pwd)
    ElMessage.success('密码已重置')
  } catch {
    /* http 层已提示 */
  }
}

async function toggleStatus(a: Agent): Promise<void> {
  const next: AgentEditableStatus = a.status === 'frozen' ? 'enabled' : 'frozen'
  const msg =
    next === 'frozen'
      ? `冻结代理「${displayName(a)}」？冻结后该代理无法登录和制卡。`
      : `启用代理「${displayName(a)}」？`
  if (!(await confirmAction(msg, { danger: next === 'frozen' }))) return
  try {
    await updateAgent(a.id, { status: next })
    ElMessage.success(next === 'frozen' ? '已冻结' : '已启用')
    refresh()
  } catch {
    /* http 层已提示 */
  }
}

/** 回收该代理（不含下级）所有未使用的卡密 */
async function recycleCards(a: Agent): Promise<void> {
  const ok = await confirmAction(
    `回收代理「${displayName(a)}」所有未使用的卡密？卡密将被直接删除且不退款；不包含其下级代理生成的卡。`,
    { danger: true, title: '回收未用卡' },
  )
  if (!ok) return
  try {
    const r = await recycleAgentCards(a.id)
    ElMessage.success(`已回收 ${r.deleted} 张未使用的卡密`)
    refresh()
  } catch {
    /* http 层已提示 */
  }
}

/** 软删除（仅冻结状态可用） */
async function removeAgent(a: Agent): Promise<void> {
  if (a.status !== 'frozen') {
    ElMessage.warning('请先冻结该代理再删除')
    return
  }
  const ok = await confirmAction(
    `删除代理「${displayName(a)}」？删除条件：已冻结、没有未删除的下级、余额为 0（当前余额 ¥${fmtMoney(a.balance)}）。删除后该代理不能登录，列表默认不再显示（状态筛选「已删除」可查），流水与卡密归属保留。`,
    { danger: true, title: '删除代理' },
  )
  if (!ok) return
  try {
    await deleteAgent(a.id)
    ElMessage.success('已删除')
    refresh()
  } catch {
    /* http 层已提示 */
  }
}

function onMore(cmd: string | number | object, a: Agent): void {
  switch (cmd) {
    case 'recycle':
      recycleCards(a)
      break
    case 'delete':
      removeAgent(a)
      break
    case 'password':
      resetPassword(a)
      break
    case 'status':
      toggleStatus(a)
      break
    case 'logs':
      router.push({ path: '/admin/balance-logs', query: { agent_id: String(a.id) } })
      break
  }
}
</script>

<template>
  <div>
    <PageHeader
      title="代理管理"
      description="多级代理：上级给下级按卡种授权并定价，代理按自己的单价扣余额制卡；余额只作制卡配额。"
    >
      <template #actions>
        <el-radio-group :model-value="mode" @update:model-value="onModeChange">
          <el-radio-button value="list">列表</el-radio-button>
          <el-radio-button value="tree">层级树</el-radio-button>
        </el-radio-group>
        <el-button :icon="Refresh" :loading="tableLoading" @click="refresh">刷新</el-button>
        <el-button v-role="WRITE_ROLES" type="primary" :icon="Plus" @click="openForm()">新建代理</el-button>
      </template>
    </PageHeader>

    <FilterBar v-if="mode === 'list'">
      <el-form-item label="关键词">
        <el-input
          v-model="filters.q"
          placeholder="用户名 / 昵称"
          clearable
          style="width: 200px"
          @keyup.enter="list.search"
        />
      </el-form-item>
      <el-form-item label="状态">
        <el-select v-model="filters.status" style="width: 110px">
          <el-option label="全部" value="" />
          <el-option label="正常" value="enabled" />
          <el-option label="冻结" value="frozen" />
          <el-option label="已删除" value="deleted" />
        </el-select>
      </el-form-item>
      <el-form-item label="上级">
        <el-select v-model="filters.parent" filterable style="width: 220px">
          <el-option label="全部" value="" />
          <el-option label="仅一级代理" value="0" />
          <el-option v-for="a in allAgents" :key="a.id" :label="`${displayName(a)} 的下级`" :value="String(a.id)" />
        </el-select>
      </el-form-item>
      <template #actions>
        <el-button type="primary" :icon="Search" @click="list.search">查询</el-button>
      </template>
    </FilterBar>

    <section class="data-card">
      <div class="data-card-bar">
        <span class="muted">{{ mode === 'tree' ? '层级树视图（展开查看多级归属关系）' : '列表视图' }}</span>
        <span v-if="mode === 'list'" class="spacer"
          >共 <b class="num">{{ total }}</b> 个代理</span
        >
      </div>
      <el-table
        v-loading="tableLoading"
        :data="tableData"
        row-key="id"
        :default-expand-all="mode === 'tree'"
        :tree-props="{ children: 'children' }"
        empty-text="暂无代理"
        @sort-change="onSortChange"
      >
        <Col prop="username" label="代理" min-width="170" :sortable="sortable">
          <template #default="{ row }: { row: Agent }">
            <div class="agent-name">{{ row.nickname || row.username }}</div>
            <div class="muted mono small">{{ row.username }} · #{{ row.id }}</div>
          </template>
        </Col>
        <Col prop="level" label="级别" width="80" align="center" :sortable="sortable">
          <template #default="{ row }: { row: Agent }">{{ row.level }} 级</template>
        </Col>
        <Col v-if="mode === 'list'" label="上级" min-width="100" show-overflow-tooltip>
          <template #default="{ row }: { row: Agent }">{{ row.parent_name ?? '-' }}</template>
        </Col>
        <Col label="状态" width="76" align="center">
          <template #default="{ row }: { row: Agent }">
            <el-tag :type="agentStatus(row).type" size="small">{{ agentStatus(row).label }}</el-tag>
          </template>
        </Col>
        <Col prop="balance" label="余额（元）" width="120" align="right" :sortable="sortable">
          <template #default="{ row }: { row: Agent }"
            ><b class="num">{{ fmtMoney(row.balance) }}</b></template
          >
        </Col>
        <Col label="下级" width="76" align="center">
          <template #default="{ row }: { row: Agent }"
            ><span class="num">{{ row.sub_count }} / {{ row.max_sub_agents }}</span></template
          >
        </Col>
        <Col label="能力" width="70" align="center">
          <template #default="{ row }: { row: Agent }">
            <el-tooltip placement="top" :disabled="!capLabels(row.caps).length">
              <template #content>
                <div v-for="l in capLabels(row.caps)" :key="l">{{ l }}</div>
              </template>
              <span class="caps-count num">{{ capLabels(row.caps).length }} / {{ AGENT_CAPS.length }}</span>
            </el-tooltip>
          </template>
        </Col>
        <Col prop="cards_total" label="卡密" width="84" align="right" :sortable="sortable" class-name="num" />
        <Col prop="activations_30d" label="30天激活" width="84" align="right" class-name="num" />
        <Col prop="expire_at" label="到期" min-width="140" :sortable="sortable">
          <template #default="{ row }: { row: Agent }"
            ><span class="num">{{ row.expire_at === null ? '永久' : fmtTime(row.expire_at) }}</span></template
          >
        </Col>
        <Col prop="last_login_at" label="最后登录" min-width="150" :sortable="sortable">
          <template #default="{ row }: { row: Agent }">
            <div class="num">{{ fmtTime(row.last_login_at) }}</div>
            <div v-if="row.last_ip" class="muted small num">{{ row.last_ip }}</div>
          </template>
        </Col>
        <Col prop="note" label="备注" min-width="100" show-overflow-tooltip />
        <Col label="操作" width="290" fixed="right">
          <template #default="{ row }: { row: Agent }">
            <template v-if="canWrite && row.status !== 'deleted'">
              <el-button size="small" link type="primary" @click="openForm(row)">编辑</el-button>
              <el-button size="small" link type="primary" @click="openBalance(row)">充值/扣回</el-button>
              <el-button size="small" link type="primary" @click="openPerms(row)">权限</el-button>
            </template>
            <el-button size="small" link type="primary" @click="openStats(row)">统计</el-button>
            <el-button size="small" link type="primary" @click="openCards(row)">查看卡密</el-button>
            <el-dropdown
              v-if="row.status !== 'deleted'"
              trigger="click"
              @command="(cmd: string | number | object) => onMore(cmd, row)"
            >
              <el-button size="small" link type="primary"
                >更多<el-icon class="el-icon--right"><ArrowDown /></el-icon
              ></el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="logs">余额流水</el-dropdown-item>
                  <template v-if="canWrite">
                    <el-dropdown-item command="password" divided>重置密码</el-dropdown-item>
                    <el-dropdown-item command="status">
                      <span :class="row.status === 'frozen' ? '' : 'money-neg'">{{
                        row.status === 'frozen' ? '启用' : '冻结'
                      }}</span>
                    </el-dropdown-item>
                    <el-dropdown-item command="recycle" divided>
                      <span class="money-neg">回收未用卡</span>
                    </el-dropdown-item>
                    <el-dropdown-item command="delete" :disabled="row.status !== 'frozen'">
                      <span v-if="row.status !== 'frozen'">删除（需先冻结）</span>
                      <span v-else class="money-neg">删除</span>
                    </el-dropdown-item>
                  </template>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </template>
        </Col>
      </el-table>
      <div v-if="mode === 'list'" class="data-card-foot">
        <Pager
          :total="total"
          :page="page"
          :page-size="pageSize"
          @page-change="onPageChange"
          @size-change="onSizeChange"
        />
      </div>
    </section>

    <AgentFormDialog
      v-model="formVisible"
      :agent="formAgent"
      show-parent
      :parent-options="allAgents"
      show-initial-balance
      initial-balance-hint="新代理的初始余额（管理员充值，不限额），可留空。"
      :load-perm-options="loadPermOptions"
      :submit="submitForm"
    />
    <BalanceDialog
      v-if="current"
      v-model="balanceVisible"
      title="充值 / 扣回"
      :target-name="displayName(current)"
      :target-balance="current.balance"
      plus-label="充值"
      minus-label="扣回"
      :submit="submitBalance"
    />
    <AgentPermsDialog
      v-if="current"
      v-model="permsVisible"
      :agent-name="displayName(current)"
      :load-options="loadPermOptions"
      :load-perms="loadPerms"
      :save="savePerms"
    />
    <AgentStatsDialog v-if="current" v-model="statsVisible" :agent-name="displayName(current)" :load="loadStats" />
  </div>
</template>

<style scoped>
.agent-name {
  font-weight: 600;
}
.caps-count {
  cursor: default;
  border-bottom: 1px dashed var(--el-border-color-darker);
}
</style>
