<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElTableColumn } from 'element-plus'
import { ArrowDown, Plus, Refresh } from '@element-plus/icons-vue'
import PageHeader from '@/components/PageHeader.vue'
import AgentFormDialog from '@/components/AgentFormDialog.vue'
import AgentPermsDialog from '@/components/AgentPermsDialog.vue'
import BalanceDialog from '@/components/BalanceDialog.vue'
import type { AgentFormData, PermAppOption } from '@/components/types'
import {
  createSubAgent,
  deleteSubAgent,
  getSubAgentTree,
  getSubPerms,
  listMyApps,
  listSubAgents,
  recycleSubCards,
  resetSubPassword,
  setSubPerms,
  transferToSub,
  updateSubAgent,
} from '@/api/agent'
import { useAgentCaps } from '@/composables/useAgentCaps'
import { useAgentMeStore } from '@/stores/agentMe'
import type { Agent, AgentEditableStatus, AgentPermInput, AgentTreeNode, ListSort } from '@/types'
import { AGENT_CAPS, agentStatus, capLabels, fmtMoney, fmtTime } from '@/utils/format'
import { confirmAction, promptNewPassword } from '@/utils/dialogs'

const router = useRouter()
const meStore = useAgentMeStore()
const { caps: myCaps, has, loaded: capsLoaded } = useAgentCaps()
/** 发展下级（含修改下级、转账、授权）需要 sub_agents 能力 */
const canManage = computed(() => has('sub_agents'))
const canRecycle = computed(() => has('recycle'))
const Col = ElTableColumn<Agent>

const list = ref<Agent[]>([])
const loading = ref(false)
/** 直属列表 / 全部下级树 */
const mode = ref<'list' | 'tree'>('list')
const tree = ref<AgentTreeNode[]>([])
const sort = ref<ListSort | null>(null)
const sortable = computed(() => (mode.value === 'list' ? ('custom' as const) : false))
const tableData = computed<Agent[]>(() => (mode.value === 'tree' ? tree.value : list.value))

async function load(): Promise<void> {
  loading.value = true
  try {
    if (mode.value === 'tree') tree.value = await getSubAgentTree()
    else list.value = await listSubAgents({ sort: sort.value })
  } catch {
    if (mode.value === 'tree') tree.value = []
    else list.value = []
  } finally {
    loading.value = false
  }
}
function onModeChange(v: string | number | boolean | undefined): void {
  mode.value = v === 'tree' ? 'tree' : 'list'
  load()
}
function onSortChange(e: { prop?: string | null; order: 'ascending' | 'descending' | null }): void {
  sort.value = e.prop && e.order ? { prop: e.prop, order: e.order === 'ascending' ? 'asc' : 'desc' } : null
  if (mode.value === 'list') load()
}
/** 只有直属下级能编辑 / 转账 / 授权 / 删除；树里更深层的下级由其上级管理 */
const isDirect = (a: Agent): boolean => a.parent_id === me.value?.id
function refresh(): void {
  load()
  meStore.refresh()
}
onMounted(refresh)

const me = computed(() => meStore.me)
const canCreate = computed(() => canManage.value && !!me.value && me.value.sub_count < me.value.max_sub_agents)
const displayName = (a: Agent): string => (a.nickname ? `${a.nickname} (${a.username})` : a.username)

// ---------------------------------------------------------------- 新建 / 编辑

const formVisible = ref(false)
const formAgent = ref<Agent | null>(null)
function openForm(a?: Agent): void {
  if (!canManage.value) {
    ElMessage.warning('你没有「发展下级」能力')
    return
  }
  if (!a && !canCreate.value) {
    ElMessage.warning(`已达到下级数量上限（${me.value?.max_sub_agents ?? 0}）`)
    return
  }
  if (!a) meStore.refresh()
  formAgent.value = a ?? null
  formVisible.value = true
}
async function submitForm(d: AgentFormData): Promise<void> {
  const expire_at = d.expire_at === null ? null : Number(d.expire_at)
  if (formAgent.value) {
    await updateSubAgent(formAgent.value.id, {
      nickname: d.nickname,
      max_sub_agents: d.max_sub_agents,
      expire_at,
      note: d.note,
      caps: d.caps ?? undefined,
    })
  } else {
    await createSubAgent({
      username: d.username,
      password: d.password,
      nickname: d.nickname,
      max_sub_agents: d.max_sub_agents,
      expire_at,
      note: d.note || undefined,
      initial_balance: d.initial_balance ? d.initial_balance : undefined,
      caps: d.caps ?? undefined,
      perms: d.perms ?? undefined,
    })
  }
  ElMessage.success('已保存')
  refresh()
}

// ---------------------------------------------------------------- 转账

const current = ref<Agent | null>(null)
const transferVisible = ref(false)
async function openTransfer(a: Agent): Promise<void> {
  current.value = a
  await meStore.refresh()
  transferVisible.value = true
}
async function submitTransfer(amount: number, note: string): Promise<void> {
  if (!current.value) return
  const r = await transferToSub(current.value.id, { amount, note: note || undefined })
  meStore.setBalance(r.balance)
  ElMessage.success(`操作成功：我的余额 ¥${fmtMoney(r.balance)}，对方余额 ¥${fmtMoney(r.sub_balance)}`)
  load()
}

// ---------------------------------------------------------------- 权限

const permsVisible = ref(false)
function openPerms(a: Agent): void {
  current.value = a
  permsVisible.value = true
}
async function loadPermOptions(): Promise<PermAppOption[]> {
  const apps = await listMyApps()
  return apps.map((a) => ({
    app_id: a.app_id,
    name: a.name,
    card_types: a.card_types.map((t) => ({
      id: t.id,
      name: t.name,
      duration_seconds: t.duration_seconds,
      base_price: t.base_price,
      prefix: t.prefix,
      ref_price: t.price,
    })),
  }))
}
const loadPerms = () => getSubPerms(current.value!.id)
const savePerms = async (perms: AgentPermInput[]): Promise<void> => {
  await setSubPerms(current.value!.id, perms)
}

// ---------------------------------------------------------------- 其他

async function resetPassword(a: Agent): Promise<void> {
  const pwd = await promptNewPassword(displayName(a))
  if (pwd === null) return
  try {
    await resetSubPassword(a.id, pwd)
    ElMessage.success('密码已重置')
  } catch {
    /* http 层已提示 */
  }
}

async function toggleStatus(a: Agent): Promise<void> {
  const next: AgentEditableStatus = a.status === 'frozen' ? 'enabled' : 'frozen'
  const msg =
    next === 'frozen'
      ? `冻结下级「${displayName(a)}」？冻结后该代理无法登录和制卡。`
      : `启用下级「${displayName(a)}」？`
  if (!(await confirmAction(msg, { danger: next === 'frozen' }))) return
  try {
    await updateSubAgent(a.id, { status: next })
    ElMessage.success(next === 'frozen' ? '已冻结' : '已启用')
    load()
  } catch {
    /* http 层已提示 */
  }
}

/** 回收直属下级未使用的卡密（需要 recycle 能力） */
async function recycleCards(a: Agent): Promise<void> {
  const ok = await confirmAction(
    `回收下级「${displayName(a)}」所有未使用的卡密？卡密将被直接删除且不退款；不包含其再下级生成的卡。`,
    { danger: true, title: '回收未用卡' },
  )
  if (!ok) return
  try {
    const r = await recycleSubCards(a.id)
    ElMessage.success(`已回收 ${r.deleted} 张未使用的卡密`)
    load()
  } catch {
    /* http 层已提示 */
  }
}

/** 删除直属下级（软删除）：已冻结、无下级、余额为 0；管理员冻结的只能由管理员删除 */
async function removeSub(a: Agent): Promise<void> {
  const ok = await confirmAction(
    `删除下级「${displayName(a)}」？要求该代理已冻结、没有下级且余额为 0。删除后该账号不能再登录，其生成的卡密与流水保留。`,
    { danger: true, title: '删除下级' },
  )
  if (!ok) return
  try {
    await deleteSubAgent(a.id)
    ElMessage.success('已删除')
    refresh()
  } catch {
    /* http 层已提示 */
  }
}

/** 查看该下级（含其整棵子树）生成的卡密 */
function viewCards(a: Agent): void {
  router.push({ path: '/agent/cards', query: { owner_agent_id: String(a.id), include_subs: '1' } })
}

function onMore(cmd: string | number | object, a: Agent): void {
  if (cmd === 'password') resetPassword(a)
  else if (cmd === 'status') toggleStatus(a)
  else if (cmd === 'recycle') recycleCards(a)
  else if (cmd === 'delete') removeSub(a)
}
</script>

<template>
  <div>
    <PageHeader
      title="下级代理"
      description="给下级授权卡种、定单价（不能低于我的单价）、转余额；只有直属下级能编辑，更深层的由其上级管理。"
    >
      <template #title-extra>
        <el-tag v-if="me" type="info" effect="plain" round>{{ me.sub_count }} / {{ me.max_sub_agents }} 个下级</el-tag>
      </template>
      <template #actions>
        <el-radio-group :model-value="mode" size="default" @change="onModeChange">
          <el-radio-button value="list">直属下级</el-radio-button>
          <el-radio-button value="tree">全部下级（树）</el-radio-button>
        </el-radio-group>
        <el-button :icon="Refresh" :loading="loading" @click="refresh">刷新</el-button>
        <el-button type="primary" :icon="Plus" :disabled="!canCreate" @click="openForm()">新建下级</el-button>
      </template>
    </PageHeader>
    <el-alert
      v-if="capsLoaded && !canManage"
      type="info"
      :closable="false"
      show-icon
      title="你的账户没有「发展下级」能力，只能查看下级代理，如需开通请联系上级。"
      style="margin-bottom: 16px"
    />
    <el-alert
      v-else-if="me && me.max_sub_agents === 0"
      type="info"
      :closable="false"
      show-icon
      title="你的账户不允许发展下级代理，如需开通请联系上级。"
      style="margin-bottom: 16px"
    />

    <section class="data-card">
      <div class="data-card-bar">
        <span class="muted">{{ mode === 'tree' ? '全部下级层级树视图' : '直属下级列表' }}</span>
        <span class="spacer"
          >共 <b class="num">{{ tableData.length }}</b> {{ mode === 'tree' ? '个顶级分支' : '个直属下级' }}</span
        >
      </div>
      <el-table
        v-loading="loading"
        :data="tableData"
        row-key="id"
        :default-expand-all="mode === 'tree'"
        :tree-props="{ children: 'children' }"
        empty-text="暂无下级代理"
        @sort-change="onSortChange"
      >
        <Col prop="username" label="代理" min-width="180" :sortable="sortable">
          <template #default="{ row }: { row: Agent }">
            <div class="agent-name">{{ row.nickname || row.username }}</div>
            <div class="muted mono small">{{ row.username }}</div>
          </template>
        </Col>
        <Col v-if="mode === 'tree'" label="级别" width="64" align="center">
          <template #default="{ row }: { row: Agent }">{{ row.level }} 级</template>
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
        <Col prop="expire_at" label="到期" min-width="140" :sortable="sortable">
          <template #default="{ row }: { row: Agent }"
            ><span class="num">{{ row.expire_at === null ? '永久' : fmtTime(row.expire_at) }}</span></template
          >
        </Col>
        <Col prop="last_login_at" label="最后登录" min-width="150" :sortable="sortable">
          <template #default="{ row }: { row: Agent }"
            ><span class="num">{{ fmtTime(row.last_login_at) }}</span></template
          >
        </Col>
        <Col prop="note" label="备注" min-width="100" show-overflow-tooltip />
        <Col label="操作" width="280" fixed="right">
          <template #default="{ row }: { row: Agent }">
            <el-button size="small" link type="primary" @click="viewCards(row)">查看卡密</el-button>
            <el-tooltip v-if="!isDirect(row)" content="非直属下级，由其上级代理管理" placement="top">
              <span class="muted" style="font-size: 12px; margin-left: 6px">间接下级</span>
            </el-tooltip>
            <template v-else-if="row.status !== 'deleted' && (canManage || canRecycle)">
              <template v-if="canManage">
                <el-button size="small" link type="primary" @click="openForm(row)">编辑</el-button>
                <el-button size="small" link type="primary" @click="openTransfer(row)">转账/撤回</el-button>
                <el-button size="small" link type="primary" @click="openPerms(row)">权限</el-button>
              </template>
              <el-dropdown trigger="click" @command="(cmd: string | number | object) => onMore(cmd, row)">
                <el-button size="small" link type="primary"
                  >更多<el-icon class="el-icon--right"><ArrowDown /></el-icon
                ></el-button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <template v-if="canManage">
                      <el-dropdown-item command="password">重置密码</el-dropdown-item>
                      <el-dropdown-item command="status">
                        <span :class="row.status === 'frozen' ? '' : 'money-neg'">{{
                          row.status === 'frozen' ? '启用' : '冻结'
                        }}</span>
                      </el-dropdown-item>
                    </template>
                    <el-dropdown-item v-if="canRecycle" command="recycle" :divided="canManage">
                      <span class="money-neg">回收未用卡</span>
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canManage" command="delete" :disabled="row.status !== 'frozen'">
                      <span v-if="row.status !== 'frozen'">删除（需先冻结）</span>
                      <span v-else class="money-neg">删除</span>
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </template>
          </template>
        </Col>
      </el-table>
    </section>

    <AgentFormDialog
      v-model="formVisible"
      :agent="formAgent"
      show-initial-balance
      :my-balance="me?.balance ?? null"
      :cap-options="myCaps"
      :load-perm-options="loadPermOptions"
      perm-ref-price-label="我的单价"
      :submit="submitForm"
    />
    <BalanceDialog
      v-if="current"
      v-model="transferVisible"
      title="转账 / 撤回"
      :target-name="displayName(current)"
      :target-balance="current.balance"
      :my-balance="me?.balance ?? 0"
      plus-label="转给下级"
      minus-label="从下级撤回"
      :submit="submitTransfer"
    />
    <AgentPermsDialog
      v-if="current"
      v-model="permsVisible"
      :agent-name="displayName(current)"
      ref-price-label="我的单价"
      :load-options="loadPermOptions"
      :load-perms="loadPerms"
      :save="savePerms"
    />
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
