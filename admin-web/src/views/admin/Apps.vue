<script setup lang="ts">
import { LIMITS } from '@limits'
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox, ElTableColumn, type FormInstance, type FormRules } from 'element-plus'
import { ArrowDown, Plus, Refresh } from '@element-plus/icons-vue'
import PageHeader from '@/components/PageHeader.vue'
import NumberInput from '@/components/NumberInput.vue'
import TrialRecordsDialog from '@/components/TrialRecordsDialog.vue'
import {
  cloneApp,
  createApp,
  deleteApp,
  deleteAppVersion,
  freezeApp,
  listAppVersions,
  restoreAppVersion,
  unbindAllDevices,
  unfreezeApp,
  updateApp,
} from '@/api/admin'
import { useAppsStore } from '@/stores/apps'
import { useAuthStore } from '@/stores/auth'
import { WRITE_ROLES } from '@/directives/role'
import type { App, AppInput, AppVersion } from '@/types'
import { APP_STATUS, fmtTime, secondsToHours } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'

const appsStore = useAppsStore()
const auth = useAuthStore()
const router = useRouter()
const canWrite = computed(() => auth.hasRole(WRITE_ROLES))
const Col = ElTableColumn<App>

async function reload(): Promise<void> {
  await appsStore.load(true).catch(() => undefined)
}
onMounted(reload)

// ---------------------------------------------------------------- 表单

const blank = (): AppInput => ({
  app_id: '',
  name: '',
  status: 'enabled',
  maintenance_msg: '',
  latest_version: '1.0.0',
  min_version: '',
  force_update: false,
  update_url: '',
  update_notes: '',
  update_md5: '',
  heartbeat_interval: 30,
  allow_multi_login: false,
  max_unbinds: 3,
  unbind_deduct_hours: 0,
  trial_enabled: false,
  trial_seconds: 24 * 3600,
})

const dialog = ref(false)
const editing = ref<App | null>(null)
const saving = ref(false)
const formRef = ref<FormInstance>()
const form = reactive<AppInput>(blank())

/** 试用时长：表单按小时输入，提交为秒 */
const trialHours = computed<number>({
  get: () => secondsToHours(form.trial_seconds),
  set: (h) => {
    form.trial_seconds = Math.round(h * 3600)
  },
})

const rules: FormRules = {
  app_id: [
    { required: true, message: '请输入 app_id', trigger: 'blur' },
    { pattern: /^[A-Za-z0-9_-]{1,64}$/, message: '只能包含字母、数字、下划线、横线（最长 64）', trigger: 'blur' },
  ],
  name: [{ required: true, message: '请输入应用名称', trigger: 'blur' }],
  heartbeat_interval: [{ required: true, message: '请输入心跳间隔', trigger: 'change' }],
}

function openForm(app?: App): void {
  editing.value = app ?? null
  const base = blank()
  if (app) {
    for (const k of Object.keys(base) as (keyof AppInput)[]) {
      // 值为空（null）的字段保留表单的默认值
      ;(base as Record<keyof AppInput, unknown>)[k] = app[k] ?? base[k]
    }
  }
  Object.assign(form, base)
  dialog.value = true
  formRef.value?.clearValidate()
}

async function save(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  saving.value = true
  try {
    if (editing.value) {
      const { app_id: _omit, ...body } = form
      void _omit
      await updateApp(editing.value.app_id, body)
    } else {
      await createApp({ ...form })
    }
    ElMessage.success('已保存')
    dialog.value = false
    await reload()
  } catch {
    /* http 层已提示 */
  } finally {
    saving.value = false
  }
}

async function remove(app: App): Promise<void> {
  if (
    !(await confirmAction(
      `删除应用 ${app.app_id} 将同时删除其全部卡密、卡种、变量、公告、试用记录、黑名单，以及代理对其卡种的授权，且不可恢复。确定？`,
      { danger: true },
    ))
  )
    return
  try {
    await deleteApp(app.app_id)
    ElMessage.success('已删除')
    await reload()
  } catch {
    /* http 层已提示 */
  }
}

// ---------------------------------------------------------------- 冻结 / 解冻

const freezingId = ref<string | null>(null)

async function freeze(app: App): Promise<void> {
  let note: string
  try {
    const { value } = await ElMessageBox.prompt(
      `冻结后，应用「${app.name}」的所有在线用户将立即下线，客户端无法登录、心跳与试用；所有已激活计时卡的剩余时长被记录、计时停止，解冻后恢复。可填写备注（选填）：`,
      `冻结应用 ${app.app_id}`,
      {
        type: 'warning',
        inputPlaceholder: '备注（选填），如：服务器迁移',
        inputValue: '',
        inputValidator: (v: string) => (v ?? '').length <= 200 || '备注最多 200 个字符',
        confirmButtonText: '确定冻结',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
      },
    )
    note = (value ?? '').trim()
  } catch {
    return
  }
  freezingId.value = app.app_id
  try {
    const r = await freezeApp(app.app_id, note || undefined)
    ElMessage.success(`已冻结，${r?.cards ?? 0} 张卡计时暂停，${r?.sessions ?? 0} 个会话下线`)
    await reload()
  } catch {
    /* http 层已提示 */
  } finally {
    freezingId.value = null
  }
}

// ---------------------------------------------------------------- 复制应用

const cloneVisible = ref(false)
const cloneSource = ref<App | null>(null)
const cloning = ref(false)
const cloneForm = reactive<{ app_id: string; name: string; copy_agent_perms: boolean }>({
  app_id: '',
  name: '',
  copy_agent_perms: false,
})
function openClone(app: App): void {
  cloneSource.value = app
  Object.assign(cloneForm, { app_id: '', name: `${app.name} 副本`, copy_agent_perms: false })
  cloneVisible.value = true
}
async function doClone(): Promise<void> {
  if (!cloneSource.value) return
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(cloneForm.app_id) || !cloneForm.name.trim()) {
    ElMessage.warning('请填写合法的 app_id 和名称')
    return
  }
  cloning.value = true
  try {
    const r = await cloneApp(cloneSource.value.app_id, {
      app_id: cloneForm.app_id,
      name: cloneForm.name.trim(),
      copy_agent_perms: cloneForm.copy_agent_perms,
    })
    ElMessage.success(
      `已复制：${r.card_types} 个卡种、${r.vars} 个变量、${r.functions} 个云函数、${r.resources} 个资源文件${cloneForm.copy_agent_perms ? `、${r.agent_perms} 条代理授权` : ''}`,
    )
    cloneVisible.value = false
    await reload()
  } catch {
    /* http 层已提示 */
  } finally {
    cloning.value = false
  }
}

// ---------------------------------------------------------------- 版本历史

const versionsVisible = ref(false)
const versionsApp = ref<App | null>(null)
const versions = ref<AppVersion[]>([])
const versionsLoading = ref(false)
const VCol = ElTableColumn<AppVersion>
async function openVersions(app: App): Promise<void> {
  versionsApp.value = app
  versionsVisible.value = true
  versionsLoading.value = true
  try {
    versions.value = await listAppVersions(app.app_id)
  } catch {
    versions.value = []
  } finally {
    versionsLoading.value = false
  }
}
async function restoreVersion(v: AppVersion): Promise<void> {
  if (!versionsApp.value) return
  if (
    !(await confirmAction(
      `把「${versionsApp.value.name}」的更新设置恢复为版本 ${v.version}（${v.force_update ? '强制' : '非强制'}，下载地址 ${v.update_url || '空'}）？`,
    ))
  )
    return
  try {
    await restoreAppVersion(versionsApp.value.app_id, v.id)
    ElMessage.success('已恢复')
    await reload()
    openVersions(versionsApp.value)
  } catch {
    /* http 层已提示 */
  }
}
async function removeVersion(v: AppVersion): Promise<void> {
  if (!versionsApp.value) return
  try {
    await deleteAppVersion(versionsApp.value.app_id, v.id)
    openVersions(versionsApp.value)
  } catch {
    /* http 层已提示 */
  }
}

/** 整应用清理绑定 */
async function unbindAll(app: App): Promise<void> {
  if (
    !(await confirmAction(
      `清理「${app.name}」下所有卡的全部设备绑定？在线用户会掉线，下次登录自动重新绑定；不计解绑次数、不扣时。换了机器码算法后用。`,
      { danger: true },
    ))
  )
    return
  try {
    const r = await unbindAllDevices(app.app_id)
    ElMessage.success(`已清理 ${r.cards} 张卡的 ${r.devices} 个设备绑定`)
    reload()
  } catch {
    /* http 层已提示 */
  }
}

async function unfreeze(app: App): Promise<void> {
  const ok = await confirmAction(
    `解冻应用「${app.name}」后，用户可重新登录；因应用冻结而停止计时的卡密恢复为「解冻时间 + 冻结前剩余时长」，单独冻结的卡密保持冻结。确定解冻？`,
    { title: `解冻应用 ${app.app_id}` },
  )
  if (!ok) return
  freezingId.value = app.app_id
  try {
    const r = await unfreezeApp(app.app_id)
    ElMessage.success(`已解冻，${r?.cards ?? 0} 张卡恢复计时`)
    await reload()
  } catch {
    /* http 层已提示 */
  } finally {
    freezingId.value = null
  }
}

// ---------------------------------------------------------------- 试用记录

const trialsVisible = ref(false)
const trialsApp = ref<App | null>(null)

function openTrials(app: App): void {
  trialsApp.value = app
  trialsVisible.value = true
}

function go(path: string, app: App): void {
  router.push({ path, query: { app_id: app.app_id } })
}

/** 「更多」菜单：跳转与低频操作收进下拉，行内只留高频按钮 */
function onMore(cmd: string | number | object, app: App): void {
  switch (cmd) {
    case 'vars':
      go('/admin/vars', app)
      break
    case 'functions':
      go('/admin/functions', app)
      break
    case 'resources':
      go('/admin/resources', app)
      break
    case 'announcements':
      go('/admin/announcements', app)
      break
    case 'trials':
      openTrials(app)
      break
    case 'versions':
      openVersions(app)
      break
    case 'clone':
      openClone(app)
      break
    case 'freeze':
      if (app.frozen_at) unfreeze(app)
      else freeze(app)
      break
    case 'unbind_all':
      unbindAll(app)
      break
    case 'delete':
      remove(app)
      break
  }
}
</script>

<template>
  <div>
    <PageHeader
      title="应用管理"
      description="每个应用对应一个 app_id，客户端用它握手；卡种、卡密、变量、公告都挂在应用下。"
    >
      <template #actions>
        <el-button :icon="Refresh" :loading="appsStore.loading" @click="reload">刷新</el-button>
        <el-button v-role="WRITE_ROLES" type="primary" :icon="Plus" @click="openForm()">新建应用</el-button>
      </template>
    </PageHeader>

    <el-table
      v-loading="appsStore.loading"
      :data="appsStore.apps"
      empty-text="还没有应用，点右上角「新建应用」创建第一个"
    >
      <Col label="应用" min-width="158">
        <template #default="{ row }: { row: App }">
          <div class="app-cell">
            <span class="app-badge">{{ (row.name || row.app_id || '?').trim().slice(0, 1).toUpperCase() }}</span>
            <div class="app-info">
              <div class="app-name">{{ row.name }}</div>
              <div class="mono muted small">{{ row.app_id }}</div>
            </div>
          </div>
        </template>
      </Col>
      <Col label="状态" width="84" align="center">
        <template #default="{ row }: { row: App }">
          <el-tag :type="APP_STATUS[row.status]?.type ?? 'info'" size="small">{{
            APP_STATUS[row.status]?.label ?? row.status
          }}</el-tag>
          <el-tooltip v-if="row.frozen_at" :content="`冻结时间：${fmtTime(row.frozen_at)}`" placement="top">
            <el-tag type="danger" size="small" effect="dark" class="frozen-tag">冻结中</el-tag>
          </el-tooltip>
        </template>
      </Col>
      <Col label="版本" min-width="92">
        <template #default="{ row }: { row: App }">
          <div class="ver-row">
            <span class="mono">{{ row.latest_version }}</span>
            <el-tag v-if="row.force_update" type="danger" size="small">强制</el-tag>
          </div>
          <div v-if="row.min_version" class="muted small mono">最低 {{ row.min_version }}</div>
        </template>
      </Col>
      <Col prop="heartbeat_interval" label="心跳" width="58" align="center">
        <template #default="{ row }: { row: App }"
          ><span class="num">{{ row.heartbeat_interval }}s</span></template
        >
      </Col>
      <Col label="多开" width="54" align="center">
        <template #default="{ row }: { row: App }">
          <span :class="row.allow_multi_login ? '' : 'muted'">{{ row.allow_multi_login ? '允许' : '禁止' }}</span>
        </template>
      </Col>
      <Col label="解绑" width="76" align="center">
        <template #default="{ row }: { row: App }"
          ><span class="num"
            >{{ row.max_unbinds < 0 ? '不限' : row.max_unbinds }} / {{ row.unbind_deduct_hours }}h</span
          ></template
        >
      </Col>
      <Col label="试用" width="86" align="center">
        <template #default="{ row }: { row: App }">
          <el-tag v-if="row.trial_enabled" type="success" size="small" effect="plain"
            >{{ secondsToHours(row.trial_seconds) }}h</el-tag
          >
          <span v-else class="muted">关闭</span>
        </template>
      </Col>
      <Col label="试用数" width="68" align="center">
        <template #default="{ row }: { row: App }">
          <el-button link type="primary" class="num" @click="openTrials(row)">{{ row.trials ?? 0 }}</el-button>
        </template>
      </Col>
      <Col label="在线" width="66" align="center">
        <template #default="{ row }: { row: App }">
          <span v-if="row.online" class="online-pill num"><i class="dot" />{{ row.online }}</span>
          <span v-else class="muted num">0</span>
        </template>
      </Col>
      <Col label="操作" width="190" fixed="right">
        <template #default="{ row }: { row: App }">
          <el-button v-if="canWrite" size="small" link type="primary" @click="openForm(row)">编辑</el-button>
          <el-button size="small" link type="primary" @click="go('/admin/card-types', row)">卡种</el-button>
          <el-button size="small" link type="primary" @click="go('/admin/cards', row)">卡密</el-button>
          <el-dropdown trigger="click" @command="(cmd: string | number | object) => onMore(cmd, row)">
            <el-button size="small" link type="primary" :loading="freezingId === row.app_id"
              >更多<el-icon class="el-icon--right"><ArrowDown /></el-icon
            ></el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="vars">远程变量</el-dropdown-item>
                <el-dropdown-item command="functions">云函数</el-dropdown-item>
                <el-dropdown-item command="resources">资源文件</el-dropdown-item>
                <el-dropdown-item command="announcements">公告</el-dropdown-item>
                <el-dropdown-item command="trials" divided>试用记录</el-dropdown-item>
                <el-dropdown-item command="versions">版本历史</el-dropdown-item>
                <template v-if="canWrite">
                  <el-dropdown-item command="clone" divided>复制应用</el-dropdown-item>
                  <el-dropdown-item command="freeze">
                    <span :class="row.frozen_at ? 'money-pos' : 'money-neg'">{{
                      row.frozen_at ? '解冻应用' : '冻结应用'
                    }}</span>
                  </el-dropdown-item>
                  <el-dropdown-item command="unbind_all">清理全部绑定</el-dropdown-item>
                  <el-dropdown-item command="delete" divided><span class="money-neg">删除应用</span></el-dropdown-item>
                </template>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </template>
      </Col>
    </el-table>

    <!-- 复制应用 -->
    <el-dialog v-model="cloneVisible" title="复制应用" width="540px" :close-on-click-modal="false">
      <div class="dialog-ctx">
        <span class="dialog-ctx-label">源应用</span>
        <span class="fixed-app">{{ cloneSource?.name ?? '' }}</span>
        <span class="muted mono small">{{ cloneSource?.app_id ?? '' }}</span>
      </div>
      <p class="hint" style="margin: 0 0 16px">
        复制设置、卡种、远程变量、云函数、资源文件到新应用；不复制卡密、公告、试用记录、黑名单。
      </p>
      <el-form label-position="top">
        <div class="form-grid">
          <el-form-item label="新 app_id">
            <el-input v-model="cloneForm.app_id" class="mono" placeholder="字母、数字、下划线、横线" />
          </el-form-item>
          <el-form-item label="新应用名称">
            <el-input v-model="cloneForm.name" :maxlength="LIMITS.app.nameMax" placeholder="输入新应用名称" />
          </el-form-item>
          <el-form-item class="span-2">
            <div class="toggle-tile">
              <div class="toggle-tile-meta">
                <span class="toggle-tile-title">同步复制代理授权</span>
                <span class="toggle-tile-desc">把代理对源应用卡种的授权和单价按卡种一并复制</span>
              </div>
              <el-switch v-model="cloneForm.copy_agent_perms" />
            </div>
          </el-form-item>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="cloneVisible = false">取消</el-button>
        <el-button type="primary" :loading="cloning" @click="doClone">确认复制</el-button>
      </template>
    </el-dialog>

    <!-- 版本历史 -->
    <el-dialog v-model="versionsVisible" :title="`版本历史 - ${versionsApp?.name ?? ''}`" width="820px">
      <p class="muted" style="margin-top: 0">每次在「编辑应用」里改动更新设置都会记一条；可以恢复为当前设置。</p>
      <el-table v-loading="versionsLoading" :data="versions" size="small" empty-text="还没有版本记录">
        <VCol prop="version" label="版本" width="100" />
        <VCol prop="min_version" label="最低版本" width="100" />
        <VCol label="强制" width="70" align="center"
          ><template #default="{ row }: { row: AppVersion }">{{ row.force_update ? '是' : '否' }}</template></VCol
        >
        <VCol prop="update_url" label="下载地址" min-width="200" show-overflow-tooltip />
        <VCol prop="update_notes" label="说明" min-width="160" show-overflow-tooltip />
        <VCol label="时间" width="150"
          ><template #default="{ row }: { row: AppVersion }">{{ fmtTime(row.created_at) }}</template></VCol
        >
        <VCol prop="created_by" label="操作人" width="90" />
        <VCol v-if="canWrite" label="操作" width="110">
          <template #default="{ row }: { row: AppVersion }">
            <el-button size="small" link type="primary" @click="restoreVersion(row)">恢复</el-button>
            <el-button size="small" link type="danger" @click="removeVersion(row)">删除</el-button>
          </template>
        </VCol>
      </el-table>
    </el-dialog>

    <el-dialog
      v-model="dialog"
      :title="editing ? `编辑应用 ${editing.app_id}` : '新建应用'"
      width="760px"
      :close-on-click-modal="false"
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="app_id（客户端使用）" prop="app_id">
              <el-input v-model="form.app_id" :disabled="!!editing" placeholder="如 demo" />
              <div class="hint">只能包含字母、数字、下划线、横线，创建后不可修改</div>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="应用名称" prop="name"><el-input v-model="form.name" /></el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="状态" prop="status">
              <el-select v-model="form.status" class="w-full">
                <el-option value="enabled" label="启用" />
                <el-option value="maintenance" label="维护中（拒绝登录并显示公告）" />
                <el-option value="disabled" label="停用" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="维护公告" prop="maintenance_msg"
              ><el-input v-model="form.maintenance_msg"
            /></el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="最新版本" prop="latest_version"
              ><el-input v-model="form.latest_version"
            /></el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="最低可用版本" prop="min_version">
              <el-input v-model="form.min_version" placeholder="留空不限制" />
              <div class="hint">低于此版本的客户端无法登录（1008）；已经在线的会在下一次心跳被要求更新并下线</div>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="心跳间隔（秒）" prop="heartbeat_interval">
              <NumberInput
                v-model="form.heartbeat_interval"
                :min="LIMITS.app.heartbeatIntervalMin"
                :max="LIMITS.app.heartbeatIntervalMax"
                width="100%"
              />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="强制更新" prop="force_update">
              <div class="toggle-tile">
                <div class="toggle-tile-meta">
                  <span class="toggle-tile-title">开启强制更新</span>
                  <span class="toggle-tile-desc">旧版本客户端必须更新后才能使用</span>
                </div>
                <el-switch
                  :model-value="form.force_update"
                  @update:model-value="(v) => (form.force_update = v === true)"
                />
              </div>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="更新地址" prop="update_url"><el-input v-model="form.update_url" /></el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="更新包 MD5" prop="update_md5"
              ><el-input v-model="form.update_md5" class="mono"
            /></el-form-item>
          </el-col>
          <el-col :span="24">
            <el-form-item label="更新说明" prop="update_notes">
              <el-input v-model="form.update_notes" type="textarea" :rows="3" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="解绑次数上限" prop="max_unbinds">
              <NumberInput v-model="form.max_unbinds" :min="-1" :max="LIMITS.app.maxUnbindsMax" width="100%" />
              <div class="hint">-1 表示不限制</div>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="每次解绑扣除小时数" prop="unbind_deduct_hours">
              <NumberInput
                v-model="form.unbind_deduct_hours"
                :min="0"
                :max="LIMITS.app.unbindDeductHoursMax"
                :step="0.5"
                :precision="1"
                width="100%"
              />
            </el-form-item>
          </el-col>
          <el-col :span="24">
            <el-form-item prop="allow_multi_login">
              <div class="toggle-tile">
                <div class="toggle-tile-meta">
                  <span class="toggle-tile-title">允许同设备多开</span>
                  <span class="toggle-tile-desc"
                    >同一卡密在同一台设备上同时运行多个会话；关闭则新登录踢掉旧会话（多设备数量由卡种决定）</span
                  >
                </div>
                <el-switch
                  :model-value="form.allow_multi_login"
                  @update:model-value="(v) => (form.allow_multi_login = v === true)"
                />
              </div>
            </el-form-item>
          </el-col>
          <el-col :span="24">
            <el-divider content-position="left">试用设置</el-divider>
          </el-col>
          <el-col :span="12">
            <el-form-item label="开启试用" prop="trial_enabled">
              <div class="toggle-tile">
                <div class="toggle-tile-meta">
                  <span class="toggle-tile-title">允许客户端申请试用</span>
                  <span class="toggle-tile-desc">每台机器码在每个应用下限试一次</span>
                </div>
                <el-switch
                  :model-value="form.trial_enabled"
                  @update:model-value="(v) => (form.trial_enabled = v === true)"
                />
              </div>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="试用时长（小时）" prop="trial_seconds">
              <NumberInput
                v-model="trialHours"
                :min="0.5"
                :max="LIMITS.app.trialSecondsMax / 3600"
                :step="1"
                :precision="1"
                :disabled="!form.trial_enabled"
                width="100%"
              />
            </el-form-item>
          </el-col>
          <el-col :span="24">
            <div class="hint">
              每个机器码在每个应用下只能试用一次，按机器码记录，不生成卡密。试用记录在列表「操作」里的「试用记录」查看或重置。
            </div>
          </el-col>
        </el-row>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>

    <TrialRecordsDialog v-model="trialsVisible" :app="trialsApp" @changed="reload" />
  </div>
</template>

<style scoped>
.frozen-tag {
  margin-left: 4px;
}
.app-cell {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.app-badge {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-family: var(--as-font-display);
  font-size: 13px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.app-info {
  min-width: 0;
}
.app-name {
  font-weight: 600;
  color: var(--el-text-color-primary);
}
.ver-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.online-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 9999px;
  background: var(--el-color-success-light-9);
  color: var(--el-color-success);
  font-size: 12px;
  font-weight: 600;
}
</style>
