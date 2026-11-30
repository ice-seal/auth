<script setup lang="ts">
import { LIMITS } from '@limits'
import { computed, reactive, ref } from 'vue'
import { ElMessage, ElTableColumn, type FormInstance, type FormRules } from 'element-plus'
import { Plus, Search } from '@element-plus/icons-vue'
import CurrentAppTag from '@/components/CurrentAppTag.vue'
import PageHeader from '@/components/PageHeader.vue'
import FilterBar from '@/components/FilterBar.vue'
import Pager from '@/components/Pager.vue'
import { createBlacklist, deleteBlacklist, listBlacklist } from '@/api/admin'
import { usePagedList } from '@/composables/usePagedList'
import { useAppScope } from '@/composables/useAppScope'
import { useAppsStore } from '@/stores/apps'
import { useAuthStore } from '@/stores/auth'
import { WRITE_ROLES } from '@/directives/role'
import type { BlacklistEntry, BlacklistKind, BlacklistQuery, BlacklistType } from '@/types'
import { DATE_SHORTCUTS, fmtTime } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'

/** 筛选「全局」时传给后端的 app_id（app_id 本身只允许 [A-Za-z0-9_-]，不会冲突） */
const GLOBAL_FILTER = '*'
/** 范围：本应用（侧边栏当前应用）或全局条目 */
type Scope = 'app' | 'global'

const appsStore = useAppsStore()
const auth = useAuthStore()
const canWrite = computed(() => auth.hasRole(WRITE_ROLES))
const Col = ElTableColumn<BlacklistEntry>

const filters = reactive<{ scope: Scope; type: BlacklistType | ''; q: string; list: BlacklistKind | '' }>({
  scope: 'app',
  type: '',
  q: '',
  list: '',
})
const buildQuery = (): BlacklistQuery => ({
  app_id: filters.scope === 'global' ? GLOBAL_FILTER : appId.value,
  type: filters.type,
  q: filters.q.trim(),
  list: filters.list,
})
const { items, total, page, pageSize, loading, load, search, onPageChange, onSizeChange } = usePagedList(
  listBlacklist,
  buildQuery,
)
/** 「本应用」跟随侧边栏当前应用；切换应用回到第一页重新查询（看「全局」时不受影响，但也重查一次无妨） */
const { appId, appName } = useAppScope(search)

function expired(e: BlacklistEntry): boolean {
  return e.expire_at !== null && e.expire_at <= Date.now()
}

// ---------------------------------------------------------------- 新增

const dialog = ref(false)
const saving = ref(false)
const formRef = ref<FormInstance>()
const form = reactive<{
  scope: Scope
  type: BlacklistType
  value: string
  note: string
  expire_at: number | null
  list: BlacklistKind
}>({
  scope: 'app',
  type: 'ip',
  value: '',
  note: '',
  expire_at: null,
  list: 'black',
})
const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-fA-F:]+$/
const rules: FormRules = {
  value: [
    { required: true, message: '请输入值', trigger: 'blur' },
    {
      validator: (_r, v: string, cb) =>
        form.type === 'ip' && !IP_RE.test(v.trim()) ? cb(new Error('IP 格式不正确')) : cb(),
      trigger: 'blur',
    },
  ],
}

function openForm(): void {
  // 范围默认跟当前筛选一致；没有应用时只能加全局条目
  Object.assign(form, {
    scope: appId.value ? filters.scope : 'global',
    type: 'ip',
    value: '',
    note: '',
    expire_at: null,
    list: filters.list === 'white' ? 'white' : 'black',
  })
  dialog.value = true
  formRef.value?.clearValidate()
}

async function save(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  if (form.scope === 'app' && !appId.value) {
    ElMessage.warning('没有当前应用，请选「全局」')
    return
  }
  saving.value = true
  try {
    await createBlacklist({
      app_id: form.scope === 'global' ? null : appId.value,
      type: form.type,
      value: form.value.trim(),
      note: form.note.trim() || undefined,
      expire_at: form.expire_at === null ? null : Number(form.expire_at),
      list: form.list,
    })
    ElMessage.success('已添加')
    dialog.value = false
    search()
  } catch {
    /* http 层已提示 */
  } finally {
    saving.value = false
  }
}

async function remove(e: BlacklistEntry): Promise<void> {
  if (
    !(await confirmAction(
      `从${e.list === 'white' ? '白' : '黑'}名单移除 ${e.type === 'ip' ? 'IP' : '机器码'}「${e.value}」？`,
      { danger: true },
    ))
  )
    return
  try {
    await deleteBlacklist(e.id)
    ElMessage.success('已移除')
    load()
  } catch {
    /* http 层已提示 */
  }
}
</script>

<template>
  <div>
    <PageHeader
      title="黑名单"
      description="命中黑名单的 IP 无法握手，命中的机器码无法登录（错误码 1018）。「本应用」是侧边栏当前应用的条目，「全局」条目对所有应用生效。白名单：同值的黑名单对它无效，白名单 IP 还不受限流，适合自己办公室或代理的固定 IP。"
    >
      <template #title-extra><CurrentAppTag /></template>
      <template #actions>
        <el-button v-role="WRITE_ROLES" type="primary" :icon="Plus" @click="openForm">添加</el-button>
      </template>
    </PageHeader>

    <FilterBar grid>
      <el-form-item label="作用范围" style="--span: 3">
        <el-radio-group
          :model-value="filters.scope"
          @update:model-value="
            (v) => {
              filters.scope = v === 'global' ? 'global' : 'app'
              search()
            }
          "
        >
          <el-radio-button value="app">本应用</el-radio-button>
          <el-radio-button value="global">全局</el-radio-button>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="名单性质" style="--span: 2">
        <el-select v-model="filters.list">
          <el-option label="全部" value="" />
          <el-option label="黑名单" value="black" />
          <el-option label="白名单" value="white" />
        </el-select>
      </el-form-item>
      <el-form-item label="标识类型" style="--span: 2">
        <el-select v-model="filters.type">
          <el-option label="全部" value="" />
          <el-option label="IP" value="ip" />
          <el-option label="机器码" value="hwid" />
        </el-select>
      </el-form-item>
      <el-form-item label="关键词" style="--span: 5">
        <el-input v-model="filters.q" placeholder="IP / 机器码 / 备注" clearable @keyup.enter="search" />
      </el-form-item>
      <template #footer>
        <span class="small muted"
          >共 <b class="num">{{ total }}</b> 条规则</span
        >
      </template>
      <template #actions>
        <el-button type="primary" :icon="Search" @click="search">查询</el-button>
      </template>
    </FilterBar>

    <section class="data-card">
      <el-table v-loading="loading" :data="items" empty-text="名单为空">
        <Col label="范围" min-width="120">
          <template #default="{ row }: { row: BlacklistEntry }">
            <el-tag v-if="row.app_id === null" type="danger" size="small" effect="plain">全局</el-tag>
            <span v-else>{{ appsStore.nameOf(row.app_id) }}</span>
          </template>
        </Col>
        <Col label="名单" width="88" align="center">
          <template #default="{ row }: { row: BlacklistEntry }">
            <el-tag size="small" :type="row.list === 'white' ? 'success' : 'danger'" effect="plain">{{
              row.list === 'white' ? '白名单' : '黑名单'
            }}</el-tag>
          </template>
        </Col>
        <Col label="类型" width="84" align="center">
          <template #default="{ row }: { row: BlacklistEntry }">
            <el-tag size="small" :type="row.type === 'ip' ? 'primary' : 'warning'">{{
              row.type === 'ip' ? 'IP' : '机器码'
            }}</el-tag>
          </template>
        </Col>
        <Col label="值" min-width="220">
          <template #default="{ row }: { row: BlacklistEntry }"
            ><span class="mono">{{ row.value }}</span></template
          >
        </Col>
        <Col prop="note" label="备注" min-width="150" show-overflow-tooltip />
        <Col label="到期" min-width="148">
          <template #default="{ row }: { row: BlacklistEntry }">
            <span v-if="row.expire_at === null" class="muted">永久</span>
            <span v-else class="num" :class="{ muted: expired(row) }"
              >{{ fmtTime(row.expire_at) }}{{ expired(row) ? '（已失效）' : '' }}</span
            >
          </template>
        </Col>
        <Col label="添加时间" min-width="148">
          <template #default="{ row }: { row: BlacklistEntry }"
            ><span class="num muted">{{ fmtTime(row.created_at) }}</span></template
          >
        </Col>
        <Col v-if="canWrite" label="操作" width="76" fixed="right">
          <template #default="{ row }: { row: BlacklistEntry }">
            <el-button size="small" link type="danger" @click="remove(row)">移除</el-button>
          </template>
        </Col>
      </el-table>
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

    <el-dialog
      v-model="dialog"
      :title="form.list === 'white' ? '添加白名单' : '添加黑名单'"
      width="560px"
      :close-on-click-modal="false"
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
        <div class="form-grid">
          <el-form-item label="名单性质" prop="list">
            <el-radio-group
              :model-value="form.list"
              @update:model-value="(v) => (form.list = v === 'white' ? 'white' : 'black')"
            >
              <el-radio-button value="black">黑名单</el-radio-button>
              <el-radio-button value="white">白名单</el-radio-button>
            </el-radio-group>
            <div class="hint">{{ form.list === 'white' ? '放行且业务接口不限流' : '拦截该 IP 或机器码的访问' }}</div>
          </el-form-item>
          <el-form-item label="标识类型" prop="type">
            <el-radio-group
              :model-value="form.type"
              @update:model-value="(v) => (form.type = v === 'hwid' ? 'hwid' : 'ip')"
            >
              <el-radio-button value="ip">IP 地址</el-radio-button>
              <el-radio-button value="hwid">机器码</el-radio-button>
            </el-radio-group>
          </el-form-item>
          <el-form-item label="作用范围" prop="scope" class="span-2">
            <el-radio-group
              :model-value="form.scope"
              @update:model-value="(v) => (form.scope = v === 'global' ? 'global' : 'app')"
            >
              <el-radio-button value="app" :disabled="!appId"
                >本应用{{ appId ? `（${appName}）` : '' }}</el-radio-button
              >
              <el-radio-button value="global">全局（所有应用）</el-radio-button>
            </el-radio-group>
          </el-form-item>
          <el-form-item :label="form.type === 'ip' ? 'IP 地址' : '机器码'" prop="value" class="span-2">
            <el-input
              v-model="form.value"
              class="mono"
              :placeholder="form.type === 'ip' ? '例如 1.2.3.4' : '粘贴客户端机器码'"
            />
          </el-form-item>
          <el-form-item label="备注（可选）" prop="note">
            <el-input v-model="form.note" :maxlength="LIMITS.remarkMax" placeholder="添加原因" />
          </el-form-item>
          <el-form-item label="到期时间（留空永久）" prop="expire_at">
            <el-date-picker
              v-model="form.expire_at"
              type="datetime"
              value-format="x"
              placeholder="不填 = 永久"
              :shortcuts="DATE_SHORTCUTS"
              clearable
            />
          </el-form-item>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">添加</el-button>
      </template>
    </el-dialog>
  </div>
</template>
