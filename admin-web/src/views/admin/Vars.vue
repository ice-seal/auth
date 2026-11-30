<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { ElMessage, ElTableColumn, type FormInstance, type FormRules } from 'element-plus'
import { Plus, Refresh, Upload } from '@element-plus/icons-vue'
import CurrentAppTag from '@/components/CurrentAppTag.vue'
import PageHeader from '@/components/PageHeader.vue'
import { deleteVar, importVars, listVars, upsertVar } from '@/api/admin'
import { useAppsStore } from '@/stores/apps'
import { useAuthStore } from '@/stores/auth'
import { useAppScope } from '@/composables/useAppScope'
import { WRITE_ROLES } from '@/directives/role'
import type { AppVar } from '@/types'
import { confirmAction } from '@/utils/dialogs'
import { fmtTime } from '@/utils/format'

const appsStore = useAppsStore()
const auth = useAuthStore()
const canWrite = computed(() => auth.hasRole(WRITE_ROLES))
const Col = ElTableColumn<AppVar>

const list = ref<AppVar[]>([])
const loading = ref(false)
const currentApp = computed(() => appsStore.apps.find((a) => a.app_id === appId.value))
/** 应用开着试用时，标了「试用可见」的变量有几个（页面上要提醒：这些等于公开） */
const trialOpen = computed(() =>
  currentApp.value?.trial_enabled ? list.value.filter((v) => v.trial_visible).length : 0,
)

async function load(): Promise<void> {
  const app = appId.value
  if (!app) {
    list.value = []
    return
  }
  loading.value = true
  try {
    const rows = await listVars(app)
    if (app !== appId.value) return // 请求途中切了应用：丢弃旧应用的结果，免得把 A 的数据显示在 B 下
    list.value = rows
  } catch {
    if (app === appId.value) list.value = []
  } finally {
    if (app === appId.value) loading.value = false
  }
}
const { appId } = useAppScope(load)

// ---------------------------------------------------------------- 表单

const dialog = ref(false)
const editing = ref<AppVar | null>(null)
const saving = ref(false)
const formRef = ref<FormInstance>()
const form = reactive<AppVar>({ key: '', value: '', remark: '', start_at: null, trial_visible: false })
const rules: FormRules = {
  key: [
    { required: true, message: '请输入键', trigger: 'blur' },
    { pattern: /^[A-Za-z0-9_.-]{1,64}$/, message: '字母、数字、下划线、点、横线，最长 64', trigger: 'blur' },
  ],
}

function openForm(v?: AppVar): void {
  editing.value = v ?? null
  Object.assign(
    form,
    v
      ? { ...v, start_at: v.start_at ?? null, trial_visible: !!v.trial_visible }
      : { key: '', value: '', remark: '', start_at: null, trial_visible: false },
  )
  dialog.value = true
  formRef.value?.clearValidate()
}

async function save(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  saving.value = true
  try {
    await upsertVar(appId.value, {
      ...form,
      start_at: form.start_at === null || form.start_at === undefined ? null : Number(form.start_at),
    })
    ElMessage.success('已保存')
    dialog.value = false
    load()
    appsStore.load(true).catch(() => undefined)
  } catch {
    /* http 层已提示 */
  } finally {
    saving.value = false
  }
}

// ---------------------------------------------------------------- 批量导入

const importVisible = ref(false)
const importText = ref('')
const importStart = ref<number | null>(null)
const importing = ref(false)
/** 每行「键=值」或「键<Tab>值」或「键 值」；# 开头为注释 */
function parseImport(text: string): AppVar[] {
  const out: AppVar[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^([A-Za-z0-9_.-]{1,64})\s*(?:=|\t|\s)\s*(.*)$/.exec(line)
    if (m) out.push({ key: m[1]!, value: m[2]!.trim(), remark: '' })
  }
  return out
}
const importPreview = computed(() => parseImport(importText.value))
async function doImport(): Promise<void> {
  const items = importPreview.value
  if (!items.length) {
    ElMessage.warning('没有识别到「键=值」行')
    return
  }
  if (items.length > 500) {
    ElMessage.warning('一次最多 500 条')
    return
  }
  importing.value = true
  try {
    await importVars(appId.value, { items, start_at: importStart.value === null ? null : Number(importStart.value) })
    ElMessage.success(`已导入 ${items.length} 条（同名覆盖）`)
    importVisible.value = false
    importText.value = ''
    load()
    appsStore.load(true).catch(() => undefined)
  } catch {
    /* http 层已提示 */
  } finally {
    importing.value = false
  }
}

async function remove(v: AppVar): Promise<void> {
  if (!(await confirmAction(`删除变量 ${v.key}？`, { danger: true }))) return
  try {
    await deleteVar(appId.value, v.key)
    ElMessage.success('已删除')
    load()
    appsStore.load(true).catch(() => undefined)
  } catch {
    /* http 层已提示 */
  }
}
</script>

<template>
  <div>
    <PageHeader title="远程变量">
      <template #description>
        用卡密登录的客户端会一次性收到全部变量，试用登录的只收到标了「试用可见」的；修改后
        <code>vars_version</code> 自增（当前
        <b>{{ currentApp ? currentApp.vars_version : '-' }}</b>），客户端可据此判断是否需要重新拉取。
      </template>
      <template #title-extra><CurrentAppTag /></template>
      <template #actions>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        <el-button v-role="WRITE_ROLES" :icon="Upload" :disabled="!appId" @click="importVisible = true"
          >批量导入</el-button
        >
        <el-button v-role="WRITE_ROLES" type="primary" :icon="Plus" :disabled="!appId" @click="openForm()"
          >新增变量</el-button
        >
      </template>
    </PageHeader>

    <el-alert
      v-if="trialOpen > 0"
      type="warning"
      show-icon
      :closable="false"
      class="trial-alert"
      :title="`这个应用开着试用，有 ${trialOpen} 个变量标了「试用可见」`"
      description="试用不需要卡密，机器码是客户端自己报的，换一个就能再试用一次——发给试用用户的变量等于公开。核心数据请关掉「试用可见」，只留试用版确实要用的。"
    />

    <el-empty v-if="!appId && !appsStore.loading" description="还没有应用，先到「应用管理」创建一个" />
    <el-table v-else v-loading="loading" :data="list" empty-text="还没有变量，点右上角「新增变量」或「批量导入」">
      <Col label="键" min-width="160">
        <template #default="{ row }: { row: AppVar }"
          ><span class="mono key">{{ row.key }}</span></template
        >
      </Col>
      <Col label="值" min-width="260">
        <template #default="{ row }: { row: AppVar }"
          ><span class="mono value">{{ row.value }}</span></template
        >
      </Col>
      <Col label="生效" width="170">
        <template #default="{ row }: { row: AppVar }">
          <el-tag v-if="row.start_at && row.start_at > Date.now()" type="warning" size="small" effect="plain"
            >{{ fmtTime(row.start_at) }} 起</el-tag
          >
          <span v-else class="muted">{{ row.start_at ? fmtTime(row.start_at) : '立即' }}</span>
        </template>
      </Col>
      <Col label="试用" width="110">
        <template #default="{ row }: { row: AppVar }">
          <el-tag v-if="row.trial_visible" type="warning" size="small" effect="plain">试用可见</el-tag>
          <span v-else class="muted">仅卡密</span>
        </template>
      </Col>
      <Col prop="remark" label="说明" min-width="160" show-overflow-tooltip />
      <Col v-if="canWrite" label="操作" width="120" fixed="right">
        <template #default="{ row }: { row: AppVar }">
          <el-button size="small" link type="primary" @click="openForm(row)">编辑</el-button>
          <el-button size="small" link type="danger" @click="remove(row)">删除</el-button>
        </template>
      </Col>
    </el-table>

    <el-dialog v-model="dialog" :title="editing ? '编辑变量' : '新增变量'" width="600px" :close-on-click-modal="false">
      <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
        <div class="form-grid">
          <el-form-item label="变量键（Key）" prop="key">
            <el-input v-model="form.key" :disabled="!!editing" class="mono" placeholder="如 api_url 或 fee_table" />
          </el-form-item>
          <el-form-item label="生效时间（留空立即生效）" prop="start_at">
            <el-date-picker
              v-model="form.start_at"
              type="datetime"
              value-format="x"
              placeholder="不填 = 立即生效"
              clearable
            />
          </el-form-item>
          <el-form-item label="变量值（Value）" prop="value" class="span-2">
            <el-input
              v-model="form.value"
              type="textarea"
              :rows="6"
              class="mono"
              placeholder="支持纯文本或 JSON 字符串"
            />
          </el-form-item>
          <el-form-item label="说明（可选）" prop="remark" class="span-2">
            <el-input v-model="form.remark" placeholder="用途备注" />
          </el-form-item>
          <el-form-item prop="trial_visible" class="span-2">
            <div class="toggle-tile">
              <div class="toggle-tile-meta">
                <span class="toggle-tile-title">允许试用用户读取</span>
                <span class="toggle-tile-desc">试用不需要卡密、换机器码可重领，打开等于公开，核心数据请勿开启</span>
              </div>
              <el-switch v-model="form.trial_visible" />
            </div>
          </el-form-item>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="importVisible" title="批量导入变量" width="620px" :close-on-click-modal="false">
      <p class="muted" style="margin-top: 0">
        每行一条，「键=值」或「键 值」（制表符 / 空格分隔），# 开头忽略；同名变量覆盖。最多 500
        条。新增的变量默认对试用用户不可见，已有变量的「试用可见」保持原样，导入后可以逐条改。
      </p>
      <el-input
        v-model="importText"
        type="textarea"
        :rows="10"
        class="mono"
        placeholder="welcome=你好&#10;max_file_mb=5&#10;api_url https://example.com"
      />
      <div class="import-foot">
        <span class="muted">统一生效时间</span>
        <el-date-picker
          v-model="importStart"
          type="datetime"
          value-format="x"
          placeholder="不填 = 立即生效"
          clearable
        />
        <span class="muted spacer"
          >识别到 <b>{{ importPreview.length }}</b> 条</span
        >
      </div>
      <template #footer>
        <el-button @click="importVisible = false">取消</el-button>
        <el-button type="primary" :loading="importing" @click="doImport">导入</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.trial-alert {
  margin-bottom: 12px;
}
.key {
  font-weight: 600;
}
.value {
  white-space: pre-wrap;
  word-break: break-all;
}
.import-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 12px;
  flex-wrap: wrap;
}
.spacer {
  margin-left: auto;
}
</style>
