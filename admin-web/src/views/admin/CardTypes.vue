<script setup lang="ts">
import { LIMITS } from '@limits'
import { computed, reactive, ref } from 'vue'
import { ElMessage, ElTableColumn, type FormInstance, type FormRules } from 'element-plus'
import { Plus, Refresh } from '@element-plus/icons-vue'
import CurrentAppTag from '@/components/CurrentAppTag.vue'
import PageHeader from '@/components/PageHeader.vue'
import MoneyInput from '@/components/MoneyInput.vue'
import DurationInput from '@/components/DurationInput.vue'
import NumberInput from '@/components/NumberInput.vue'
import { createCardType, deleteCardType, listCardTypes, updateCardType } from '@/api/admin'
import { useAppsStore } from '@/stores/apps'
import { useAuthStore } from '@/stores/auth'
import { useAppScope } from '@/composables/useAppScope'
import { WRITE_ROLES } from '@/directives/role'
import type { CardType, CardTypeUpdateInput } from '@/types'
import { fmtDuration, fmtMoney } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'

const appsStore = useAppsStore()
const auth = useAuthStore()
const canWrite = computed(() => auth.hasRole(WRITE_ROLES))
const Col = ElTableColumn<CardType>

const list = ref<CardType[]>([])
const loading = ref(false)

async function load(): Promise<void> {
  const app = appId.value
  if (!app) {
    list.value = []
    return
  }
  loading.value = true
  try {
    const rows = await listCardTypes(app)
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

const blank = (): CardTypeUpdateInput => ({
  name: '',
  duration_seconds: 86400,
  price: 0,
  agent_allowed: true,
  enabled: true,
  sort: 0,
  max_devices: 1,
  prefix: '',
  free_unbinds: 0,
  free_unbind_period_days: 0,
  points: 0,
})
const dialog = ref(false)
const editing = ref<CardType | null>(null)
const saving = ref(false)
const formRef = ref<FormInstance>()
const form = reactive<CardTypeUpdateInput>(blank())
const rules: FormRules = {
  name: [
    { required: true, message: '请输入卡种名称', trigger: 'blur' },
    { max: 50, message: '最多 50 个字符', trigger: 'blur' },
  ],
  prefix: [{ pattern: /^[A-Za-z0-9]{0,8}$/, message: '最多 8 位字母或数字', trigger: 'blur' }],
}

function openForm(ct?: CardType): void {
  editing.value = ct ?? null
  Object.assign(
    form,
    ct
      ? {
          name: ct.name,
          duration_seconds: ct.duration_seconds,
          price: ct.price,
          agent_allowed: ct.agent_allowed,
          enabled: ct.enabled,
          sort: ct.sort,
          max_devices: ct.max_devices ?? 1,
          prefix: ct.prefix ?? '',
          free_unbinds: ct.free_unbinds ?? 0,
          free_unbind_period_days: ct.free_unbind_period_days ?? 0,
          points: ct.points ?? 0,
        }
      : blank(),
  )
  dialog.value = true
  formRef.value?.clearValidate()
}

async function save(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  saving.value = true
  try {
    const body: CardTypeUpdateInput = { ...form, name: form.name.trim(), prefix: form.prefix.trim().toUpperCase() }
    if (editing.value) await updateCardType(editing.value.id, body)
    else await createCardType({ ...body, app_id: appId.value })
    ElMessage.success('已保存')
    dialog.value = false
    load()
  } catch {
    /* http 层已提示 */
  } finally {
    saving.value = false
  }
}

async function remove(ct: CardType): Promise<void> {
  if (
    !(await confirmAction(
      `删除卡种「${ct.name}」？已生成的 ${ct.cards_count} 张卡密会保留，但无法再用此卡种生成，代理对该卡种的授权与单价一并删除。`,
      { danger: true },
    ))
  )
    return
  try {
    await deleteCardType(ct.id)
    ElMessage.success('已删除')
    load()
  } catch {
    /* http 层已提示 */
  }
}

async function toggle(ct: CardType, field: 'enabled' | 'agent_allowed', value: boolean): Promise<void> {
  try {
    await updateCardType(ct.id, {
      name: ct.name,
      duration_seconds: ct.duration_seconds,
      price: ct.price,
      agent_allowed: ct.agent_allowed,
      enabled: ct.enabled,
      sort: ct.sort,
      max_devices: ct.max_devices ?? 1,
      prefix: ct.prefix ?? '',
      free_unbinds: ct.free_unbinds ?? 0,
      free_unbind_period_days: ct.free_unbind_period_days ?? 0,
      points: ct.points ?? 0,
      [field]: value,
    })
    ct[field] = value
    ElMessage.success('已更新')
  } catch {
    /* http 层已提示 */
  }
}
</script>

<template>
  <div>
    <PageHeader
      title="卡种管理"
      description="卡种按应用配置：时长 + 价格 + 设备数。代理制卡单价 = 上级在「权限」中为其设的单价，未设置时按此处基础价；关闭「允许代理」后代理无法使用该卡种制卡。"
    >
      <template #title-extra><CurrentAppTag /></template>
      <template #actions>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        <el-button v-role="WRITE_ROLES" type="primary" :icon="Plus" :disabled="!appId" @click="openForm()"
          >新建卡种</el-button
        >
      </template>
    </PageHeader>

    <el-empty v-if="!appId && !appsStore.loading" description="还没有应用，先到「应用管理」创建一个" />
    <el-table v-else v-loading="loading" :data="list" empty-text="该应用还没有卡种，点右上角「新建卡种」">
      <Col prop="id" label="ID" width="46" align="center" class-name="num" />
      <Col label="名称" min-width="104">
        <template #default="{ row }: { row: CardType }">
          <span class="name">{{ row.name }}</span>
          <el-tag v-if="!row.enabled" size="small" type="info" effect="plain" class="ml">已停用</el-tag>
        </template>
      </Col>
      <Col label="前缀" width="68">
        <template #default="{ row }: { row: CardType }"
          ><span v-if="row.prefix" class="mono">{{ row.prefix }}-</span><span v-else class="muted">-</span></template
        >
      </Col>
      <Col label="时长" min-width="72">
        <template #default="{ row }: { row: CardType }">{{ fmtDuration(row.duration_seconds) }}</template>
      </Col>
      <Col label="设备" width="54" align="center" class-name="num">
        <template #default="{ row }: { row: CardType }">{{ row.max_devices ?? 1 }}</template>
      </Col>
      <Col label="点数" width="68" align="center">
        <template #default="{ row }: { row: CardType }"
          ><span v-if="row.points > 0" class="num">{{ row.points }}</span
          ><span v-else class="muted">不计点</span></template
        >
      </Col>
      <Col label="免费解绑" width="90" align="center">
        <template #default="{ row }: { row: CardType }"
          ><span v-if="row.free_unbinds > 0 && row.free_unbind_period_days > 0"
            >每 {{ row.free_unbind_period_days }} 天 {{ row.free_unbinds }} 次</span
          ><span v-else class="muted">-</span></template
        >
      </Col>
      <Col label="价格（元）" width="86" align="right">
        <template #default="{ row }: { row: CardType }"
          ><span class="num">{{ fmtMoney(row.price) }}</span></template
        >
      </Col>
      <Col label="允许代理" width="70" align="center">
        <template #default="{ row }: { row: CardType }">
          <el-switch
            :model-value="row.agent_allowed"
            :disabled="!canWrite"
            size="small"
            @change="(v: string | number | boolean) => toggle(row, 'agent_allowed', v === true)"
          />
        </template>
      </Col>
      <Col label="启用" width="58" align="center">
        <template #default="{ row }: { row: CardType }">
          <el-switch
            :model-value="row.enabled"
            :disabled="!canWrite"
            size="small"
            @change="(v: string | number | boolean) => toggle(row, 'enabled', v === true)"
          />
        </template>
      </Col>
      <Col prop="sort" label="排序" width="52" align="center" class-name="num" />
      <Col prop="cards_count" label="已生成" width="66" align="right" class-name="num" />
      <Col v-if="canWrite" label="操作" width="96" fixed="right">
        <template #default="{ row }: { row: CardType }">
          <el-button size="small" link type="primary" @click="openForm(row)">编辑</el-button>
          <el-button size="small" link type="danger" @click="remove(row)">删除</el-button>
        </template>
      </Col>
    </el-table>

    <el-dialog
      v-model="dialog"
      :title="editing ? `编辑卡种 - ${editing.name}` : '新建卡种'"
      width="620px"
      :close-on-click-modal="false"
    >
      <div class="dialog-ctx">
        <span class="dialog-ctx-label">所属应用</span>
        <span class="fixed-app">{{ appsStore.nameOf(appId) }}</span>
        <span class="muted mono small">{{ appId }}</span>
      </div>
      <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
        <div class="form-grid">
          <el-form-item label="卡种名称" prop="name">
            <el-input v-model="form.name" placeholder="如 天卡 / 月卡 / 永久卡" />
          </el-form-item>
          <el-form-item label="卡号前缀（可选）" prop="prefix">
            <el-input
              v-model="form.prefix"
              placeholder="如 DAY（生成 DAY-XXXX-...）"
              :maxlength="LIMITS.cardType.prefixMax"
              class="mono"
            />
          </el-form-item>
          <el-form-item label="有效时长" prop="duration_seconds" class="span-2">
            <DurationInput v-model="form.duration_seconds" />
          </el-form-item>
          <el-form-item label="允许绑定设备数" prop="max_devices">
            <NumberInput v-model="form.max_devices" :min="1" :max="LIMITS.cardType.maxDevicesMax" width="100%" />
            <div class="hint w-full">单卡上限 1–100 台，满额后自助解绑可释放</div>
          </el-form-item>
          <el-form-item label="初始点数（0 = 纯计时卡）" prop="points">
            <NumberInput v-model="form.points" :min="0" :max="LIMITS.cardType.pointsMax" width="100%" />
            <div class="hint w-full">填正数即为计点卡，仅影响之后生成的卡</div>
          </el-form-item>
          <el-form-item label="代理基础单价" prop="price">
            <MoneyInput v-model="form.price" width="100%" />
            <div class="hint w-full">管理员制卡不扣费；未给代理另行定价时按此价</div>
          </el-form-item>
          <el-form-item label="排序权重" prop="sort">
            <NumberInput v-model="form.sort" :min="-LIMITS.sortAbsMax" :max="LIMITS.sortAbsMax" width="100%" />
            <div class="hint w-full">数字越小越靠前</div>
          </el-form-item>
          <el-form-item label="周期免费解绑" prop="free_unbinds" class="span-2">
            <div class="form-well">
              <div class="free-unbind-row">
                <span>每</span>
                <NumberInput
                  v-model="form.free_unbind_period_days"
                  :min="0"
                  :max="LIMITS.cardType.freeUnbindPeriodDaysMax"
                  width="110px"
                />
                <span>天赠送</span>
                <NumberInput v-model="form.free_unbinds" :min="0" :max="LIMITS.cardType.freeUnbindsMax" width="100px" />
                <span>次免费解绑</span>
              </div>
              <div class="hint">周期从激活算起，周期内前 N 次不计次不扣时；两项均为 0 即不启用。</div>
            </div>
          </el-form-item>
          <el-form-item prop="agent_allowed">
            <div class="toggle-tile">
              <div class="toggle-tile-meta">
                <span class="toggle-tile-title">允许代理制卡</span>
                <span class="toggle-tile-desc">关闭后代理不可选该卡种</span>
              </div>
              <el-switch
                :model-value="form.agent_allowed"
                @update:model-value="(v) => (form.agent_allowed = v === true)"
              />
            </div>
          </el-form-item>
          <el-form-item prop="enabled">
            <div class="toggle-tile">
              <div class="toggle-tile-meta">
                <span class="toggle-tile-title">启用此卡种</span>
                <span class="toggle-tile-desc">停用后无法继续生成新卡</span>
              </div>
              <el-switch :model-value="form.enabled" @update:model-value="(v) => (form.enabled = v === true)" />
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
.name {
  font-weight: 600;
}
.ml {
  margin-left: 6px;
}
.free-unbind-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
}
</style>
