<script setup lang="ts">
import { LIMITS } from '@limits'
import { computed, reactive, ref } from 'vue'
import { ElMessage, ElTableColumn, type FormInstance, type FormRules } from 'element-plus'
import { Plus, Refresh, VideoPlay } from '@element-plus/icons-vue'
import CurrentAppTag from '@/components/CurrentAppTag.vue'
import PageHeader from '@/components/PageHeader.vue'
import NumberInput from '@/components/NumberInput.vue'
import { createFunction, deleteFunction, listFunctions, testFunction, updateFunction } from '@/api/admin'
import { useAppsStore } from '@/stores/apps'
import { useAuthStore } from '@/stores/auth'
import { useAppScope } from '@/composables/useAppScope'
import { SUPER_ROLES } from '@/directives/role'
import type { CloudFunction, CloudFunctionInput, FunctionTestResult } from '@/types'
import { fmtTime } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'

const appsStore = useAppsStore()
const auth = useAuthStore()
const canWrite = computed(() => auth.hasRole(SUPER_ROLES))
const Col = ElTableColumn<CloudFunction>

const list = ref<CloudFunction[]>([])
const loading = ref(false)

async function load(): Promise<void> {
  const app = appId.value
  if (!app) {
    list.value = []
    return
  }
  loading.value = true
  try {
    const rows = await listFunctions(app)
    if (app !== appId.value) return // 请求途中切了应用：丢弃旧应用的结果，免得把 A 的数据显示在 B 下
    list.value = rows
  } catch {
    if (app === appId.value) list.value = []
  } finally {
    if (app === appId.value) loading.value = false
  }
}
const { appId } = useAppScope(load)

// ---------------------------------------------------------------- 表单 + 在线测试

const TEMPLATE = `// 客户端 callFunction("名字", params) 调用；必须定义 main，返回值会原样（JSON）发回客户端
// ctx: app_id / card_key / card_type / hwid / ip / is_trial / expire_at / now / vars(远程变量)
//      points(计点卡扣完本次后的剩余点数，计时卡为 null) / card_data(这张卡的卡密数据)
//      sha256(s) / md5(s) / hmacSha256(key, s) / base64Encode(s) / base64Decode(s) / randomHex(n)
function main(params, ctx) {
  // params 来自客户端，不可信，要自己校验
  const text = String(params && params.text || '');
  return { stamp: ctx.hmacSha256('change-me', ctx.card_key + ':' + text), at: ctx.now };
}
`
const blank = (): CloudFunctionInput => ({
  name: '',
  code: TEMPLATE,
  enabled: true,
  timeout_ms: 1000,
  daily_limit: 0,
  cost: 0,
  remark: '',
})
const dialog = ref(false)
const editing = ref<CloudFunction | null>(null)
const saving = ref(false)
const formRef = ref<FormInstance>()
const form = reactive<CloudFunctionInput>(blank())
const rules: FormRules = {
  name: [
    { required: true, message: '请输入函数名', trigger: 'blur' },
    {
      pattern: /^[A-Za-z_][A-Za-z0-9_]{0,63}$/,
      message: '字母 / 数字 / 下划线，字母或下划线开头，最长 64',
      trigger: 'blur',
    },
  ],
  code: [{ required: true, message: '请输入代码', trigger: 'blur' }],
}
const testParams = ref('{ "text": "hello" }')
const testing = ref(false)
const testResult = ref<FunctionTestResult | null>(null)

function openForm(f?: CloudFunction): void {
  editing.value = f ?? null
  Object.assign(
    form,
    f
      ? {
          name: f.name,
          code: f.code,
          enabled: f.enabled,
          timeout_ms: f.timeout_ms,
          daily_limit: f.daily_limit,
          cost: f.cost ?? 0,
          remark: f.remark,
        }
      : blank(),
  )
  testResult.value = null
  dialog.value = true
  formRef.value?.clearValidate()
}

async function save(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  saving.value = true
  try {
    const body: CloudFunctionInput = { ...form, name: form.name.trim() }
    if (editing.value) await updateFunction(appId.value, editing.value.id, body)
    else await createFunction(appId.value, body)
    ElMessage.success('已保存')
    dialog.value = false
    load()
  } catch {
    /* http 层已提示 */
  } finally {
    saving.value = false
  }
}

async function runTest(): Promise<void> {
  let params: unknown
  try {
    params = testParams.value.trim() ? JSON.parse(testParams.value) : null
  } catch {
    ElMessage.warning('测试参数不是合法 JSON')
    return
  }
  testing.value = true
  try {
    testResult.value = await testFunction(appId.value, { code: form.code, timeout_ms: form.timeout_ms, params })
  } catch {
    /* http 层已提示 */
  } finally {
    testing.value = false
  }
}

async function remove(f: CloudFunction): Promise<void> {
  if (!(await confirmAction(`删除云函数 ${f.name}？客户端再调用会收到 1024。`, { danger: true }))) return
  try {
    await deleteFunction(appId.value, f.id)
    ElMessage.success('已删除')
    load()
  } catch {
    /* http 层已提示 */
  }
}

async function toggle(f: CloudFunction, enabled: boolean): Promise<void> {
  try {
    await updateFunction(appId.value, f.id, {
      name: f.name,
      code: f.code,
      enabled,
      timeout_ms: f.timeout_ms,
      daily_limit: f.daily_limit,
      cost: f.cost ?? 0,
      remark: f.remark,
    })
    f.enabled = enabled
    ElMessage.success(enabled ? '已启用' : '已停用')
  } catch {
    /* http 层已提示 */
  }
}
</script>

<template>
  <div>
    <PageHeader title="云函数">
      <template #description>
        把关键算法放在服务端：客户端登录后 <code>callFunction(名字, params)</code>，服务端执行这里的 JS 并把
        <code>main</code> 的返回值发回去。 代码只有超级管理员能写；客户端传来的
        <code>params</code> 不可信，脚本里要自己校验。超时、参数 64 KB、返回 256 KB 由服务端限制。
      </template>
      <template #title-extra><CurrentAppTag /></template>
      <template #actions>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        <el-button v-role="SUPER_ROLES" type="primary" :icon="Plus" :disabled="!appId" @click="openForm()"
          >新建函数</el-button
        >
      </template>
    </PageHeader>

    <el-empty v-if="!appId && !appsStore.loading" description="还没有应用，先到「应用管理」创建一个" />
    <el-table v-else v-loading="loading" :data="list" empty-text="该应用还没有云函数">
      <Col label="名称" min-width="160">
        <template #default="{ row }: { row: CloudFunction }"
          ><span class="mono fn">{{ row.name }}</span></template
        >
      </Col>
      <Col prop="remark" label="说明" min-width="160" show-overflow-tooltip />
      <Col label="启用" width="80" align="center">
        <template #default="{ row }: { row: CloudFunction }">
          <el-switch
            :model-value="row.enabled"
            :disabled="!canWrite"
            size="small"
            @change="(v: string | number | boolean) => toggle(row, v === true)"
          />
        </template>
      </Col>
      <Col label="超时" width="90" align="right">
        <template #default="{ row }: { row: CloudFunction }"
          ><span class="num">{{ row.timeout_ms }}</span> <span class="muted">ms</span></template
        >
      </Col>
      <Col label="每卡每日上限" width="120" align="right">
        <template #default="{ row }: { row: CloudFunction }"
          ><span v-if="row.daily_limit > 0" class="num">{{ row.daily_limit }}</span
          ><span v-else class="muted">不限</span></template
        >
      </Col>
      <Col label="每次扣点" width="100" align="right">
        <template #default="{ row }: { row: CloudFunction }"
          ><span v-if="row.cost > 0" class="num">{{ row.cost }}</span
          ><span v-else class="muted">不扣</span></template
        >
      </Col>
      <Col prop="call_count" label="调用次数" width="100" align="right" class-name="num" />
      <Col label="最近调用" width="160">
        <template #default="{ row }: { row: CloudFunction }">{{
          row.last_called_at ? fmtTime(row.last_called_at) : '-'
        }}</template>
      </Col>
      <Col label="最近错误" min-width="200" show-overflow-tooltip>
        <template #default="{ row }: { row: CloudFunction }"
          ><span v-if="row.last_error" class="err">{{ row.last_error }}</span
          ><span v-else class="muted">-</span></template
        >
      </Col>
      <Col v-if="canWrite" label="操作" width="120" fixed="right">
        <template #default="{ row }: { row: CloudFunction }">
          <el-button size="small" link type="primary" @click="openForm(row)">编辑</el-button>
          <el-button size="small" link type="danger" @click="remove(row)">删除</el-button>
        </template>
      </Col>
    </el-table>

    <el-dialog
      v-model="dialog"
      :title="editing ? `编辑云函数 - ${editing.name}` : '新建云函数'"
      width="860px"
      :close-on-click-modal="false"
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
        <div class="form-grid">
          <el-form-item label="函数名" prop="name">
            <el-input v-model="form.name" class="mono" placeholder="如 sign_hash" />
          </el-form-item>
          <el-form-item label="超时与状态">
            <div class="name-row w-full">
              <NumberInput
                v-model="form.timeout_ms"
                :min="LIMITS.cloudFunction.timeoutMsMin"
                :max="LIMITS.cloudFunction.timeoutMsMax"
                width="140px"
              />
              <span class="muted small">ms</span>
              <el-switch
                :model-value="form.enabled"
                inline-prompt
                active-text="启用"
                inactive-text="停用"
                style="margin-left: auto"
                @update:model-value="(v) => (form.enabled = v === true)"
              />
            </div>
          </el-form-item>
          <el-form-item label="函数代码（JavaScript · 入口 main(params, ctx)）" prop="code" class="span-2">
            <el-input v-model="form.code" type="textarea" :rows="13" class="mono code" />
          </el-form-item>
          <el-form-item label="每卡每日调用上限（0 = 不限）" prop="daily_limit">
            <NumberInput v-model="form.daily_limit" :min="0" :max="LIMITS.cloudFunction.dailyLimitMax" width="100%" />
            <div class="hint w-full">超限返回 1028 并记入风险卡密（试用按 IP 计，每日 0 点重置）</div>
          </el-form-item>
          <el-form-item label="每次调用扣点（0 = 不扣）" prop="cost">
            <NumberInput v-model="form.cost" :min="0" :max="LIMITS.cloudFunction.costMax" width="100%" />
            <div class="hint w-full">仅对计点卡扣点，脚本出错自动退点；计时卡不受影响</div>
          </el-form-item>
          <el-form-item label="说明" prop="remark" class="span-2">
            <el-input v-model="form.remark" :maxlength="LIMITS.remarkMax" placeholder="可选，描述入参与返回结构" />
          </el-form-item>
          <el-form-item label="在线试跑" class="span-2">
            <div class="form-well">
              <div class="test-row">
                <el-input v-model="testParams" class="mono" placeholder='params（JSON，例如 {"a":1}）' />
                <el-button type="primary" plain :icon="VideoPlay" :loading="testing" @click="runTest"
                  >运行测试</el-button
                >
              </div>
              <pre v-if="testResult" class="test-out mono" :class="{ err: !testResult.ok }">{{
                testResult.ok ? `${testResult.ms} ms → ${JSON.stringify(testResult.result, null, 2)}` : testResult.error
              }}</pre>
              <div class="hint">直接执行当前编辑框代码（无需先保存），ctx.card_key 为 TEST-CARD，不计入调用次数。</div>
            </div>
          </el-form-item>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.fn {
  font-weight: 600;
}
.name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.code :deep(textarea) {
  font-family: var(--as-font-mono);
  font-size: 13px;
  line-height: 1.55;
  white-space: pre;
  overflow-x: auto;
  background: var(--as-bg-subtle);
}
.test-row {
  display: flex;
  gap: 8px;
}
.test-out {
  margin: 8px 0 0;
  padding: 10px 12px;
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border);
  border-radius: 8px;
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 200px;
  overflow: auto;
}
.err {
  color: var(--el-color-danger);
}
</style>
