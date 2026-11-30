<script setup lang="ts">
import { LIMITS } from '@limits'
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import type { Agent, AgentCap, AgentPermInput } from '@/types'
import { AGENT_CAPS, AGENT_CAP_LABEL, DATE_SHORTCUTS, fmtMoney } from '@/utils/format'
import MoneyInput from './MoneyInput.vue'
import NumberInput from './NumberInput.vue'
import PermsEditor from './PermsEditor.vue'
import type { AgentFormData, PermAppOption } from './types'

/** 代理新建 / 编辑表单（管理端与代理端共用） */

const props = withDefaults(
  defineProps<{
    /** 编辑的代理；null = 新建 */
    agent: Agent | null
    /** 是否显示「上级代理」选择（仅管理端新建） */
    showParent?: boolean
    parentOptions?: Agent[]
    /** 是否显示「初始余额」（仅新建；管理端也显示） */
    showInitialBalance?: boolean
    /** 我的余额（分，初始余额的上限与提示；null = 不限，如管理端） */
    myBalance?: number | null
    /** 初始余额下方的说明；缺省为代理端「从我的余额转入」 */
    initialBalanceHint?: string
    /** 新建时「卡种授权与单价」的可选项；不传则不显示该区块 */
    loadPermOptions?: () => Promise<PermAppOption[]>
    /** 授权表中参考价的称呼（代理端「我的单价」） */
    permRefPriceLabel?: string
    /**
     * 可授予的能力。管理端 = 全部；代理端 = 自己拥有的能力。
     * 新建时缺省勾选全部可授予的能力；编辑时显示当前能力（仅限可授予范围内）。
     */
    capOptions?: readonly AgentCap[]
    submit: (data: AgentFormData) => Promise<void>
  }>(),
  {
    showParent: false,
    parentOptions: () => [],
    showInitialBalance: false,
    myBalance: null,
    initialBalanceHint: '',
    loadPermOptions: undefined,
    permRefPriceLabel: '',
    capOptions: () => AGENT_CAPS,
  },
)

const visible = defineModel<boolean>({ required: true })

const formRef = ref<FormInstance>()
const saving = ref(false)
const isEdit = computed(() => props.agent !== null)

const blank = (): AgentFormData => ({
  username: '',
  password: '',
  nickname: '',
  parent_id: null,
  max_sub_agents: 0,
  expire_at: null,
  note: '',
  initial_balance: null,
  caps: null,
  perms: null,
})
const form = reactive<AgentFormData>(blank())

/** 能力勾选（按标准顺序展示，只含可授予的能力） */
const capChoices = computed<AgentCap[]>(() => AGENT_CAPS.filter((c) => props.capOptions.includes(c)))
const caps = ref<AgentCap[]>([])
/** 编辑时的初始能力，用于判断是否改动 */
let initialCaps: AgentCap[] = []
const sameCaps = (a: AgentCap[], b: AgentCap[]): boolean => a.length === b.length && a.every((c) => b.includes(c))

// ---------------------------------------------------------------- 卡种授权与单价（仅新建）

const showPerms = computed(() => !isEdit.value && !!props.loadPermOptions)
/** 折叠面板展开项 */
const permsOpen = ref<string[]>([])
const permOptions = ref<PermAppOption[]>([])
const permOptionsLoaded = ref(false)
const permOptionsLoading = ref(false)
const perms = ref<AgentPermInput[]>([])
const permsEditor = ref<InstanceType<typeof PermsEditor>>()
let permSeq = 0

async function loadPermOptionsOnce(): Promise<void> {
  if (!props.loadPermOptions || permOptionsLoaded.value || permOptionsLoading.value) return
  const seq = ++permSeq
  permOptionsLoading.value = true
  try {
    const opts = await props.loadPermOptions()
    if (seq !== permSeq) return
    permOptions.value = opts
    permOptionsLoaded.value = true
  } catch {
    /* http 层已提示 */
  } finally {
    if (seq === permSeq) permOptionsLoading.value = false
  }
}
// 首次展开时加载可选项
watch(permsOpen, (v) => {
  if (v.includes('perms')) loadPermOptionsOnce()
})

watch(
  visible,
  (v) => {
    if (!v) return
    const a = props.agent
    Object.assign(
      form,
      a
        ? {
            username: a.username,
            password: '',
            nickname: a.nickname,
            parent_id: a.parent_id,
            max_sub_agents: a.max_sub_agents,
            expire_at: a.expire_at,
            note: a.note,
            initial_balance: null,
          }
        : blank(),
    )
    const offered = capChoices.value
    initialCaps = a ? offered.filter((c) => (Array.isArray(a.caps) ? a.caps : AGENT_CAPS).includes(c)) : [...offered]
    caps.value = [...initialCaps]
    // 每次打开重置授权区块（可选项可能已变）
    permSeq++
    permsOpen.value = []
    permOptions.value = []
    permOptionsLoaded.value = false
    permOptionsLoading.value = false
    perms.value = []
    formRef.value?.clearValidate()
  },
  { immediate: true },
)

const rules = computed<FormRules>(() => ({
  username: isEdit.value
    ? []
    : [
        { required: true, message: '请输入用户名', trigger: 'blur' },
        { pattern: /^[A-Za-z0-9_]{3,32}$/, message: '3-32 位字母、数字或下划线', trigger: 'blur' },
      ],
  password: isEdit.value
    ? []
    : [
        { required: true, message: '请输入密码', trigger: 'blur' },
        { min: 6, max: 64, message: '密码长度 6-64 位', trigger: 'blur' },
      ],
  nickname: [{ max: 32, message: '最多 32 个字符', trigger: 'blur' }],
  initial_balance: [
    {
      validator: (_rule, value: number | null, cb) => {
        if (value !== null && props.myBalance !== null && value > props.myBalance) {
          cb(new Error(`不能超过我的余额 ${fmtMoney(props.myBalance)} 元`))
        } else cb()
      },
      trigger: 'change',
    },
  ],
}))

async function onSubmit(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  if (showPerms.value && permOptionsLoaded.value) {
    const err = permsEditor.value?.validate() ?? null
    if (err) {
      permsOpen.value = ['perms']
      ElMessage.warning(err)
      return
    }
  }
  saving.value = true
  try {
    const chosen = capChoices.value.filter((c) => caps.value.includes(c))
    await props.submit({
      ...form,
      username: form.username.trim(),
      nickname: form.nickname.trim(),
      // 编辑时未改动能力则不提交，避免把超出我可授予范围的已有能力误删
      caps: isEdit.value && sameCaps(chosen, initialCaps) ? null : chosen,
      initial_balance: isEdit.value ? null : form.initial_balance,
      perms: showPerms.value && permOptionsLoaded.value && perms.value.length ? [...perms.value] : null,
    })
    visible.value = false
  } catch {
    /* http 层已提示 */
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="isEdit ? '编辑代理' : '新建代理'"
    :width="showPerms ? '760px' : '600px'"
    append-to-body
    :close-on-click-modal="false"
  >
    <div v-if="isEdit && agent" class="dialog-ctx">
      <span class="dialog-ctx-label">代理账号</span>
      <span class="fixed-app mono">{{ agent.username }}</span>
      <span class="muted small">#{{ agent.id }} · {{ agent.level }} 级代理</span>
    </div>
    <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
      <div class="form-grid">
        <el-form-item v-if="!isEdit" label="用户名" prop="username">
          <el-input v-model="form.username" placeholder="3-32 位字母/数字/下划线" autocomplete="off" />
        </el-form-item>
        <el-form-item v-if="!isEdit" label="登录密码" prop="password">
          <el-input
            v-model="form.password"
            type="password"
            show-password
            autocomplete="new-password"
            placeholder="至少 6 位"
          />
        </el-form-item>
        <el-form-item label="显示昵称（可选）" prop="nickname">
          <el-input v-model="form.nickname" placeholder="显示名称" />
        </el-form-item>
        <el-form-item label="下级数量上限" prop="max_sub_agents">
          <NumberInput v-model="form.max_sub_agents" :min="0" :max="LIMITS.agent.maxSubAgentsMax" width="100%" />
          <div class="hint">0 = 不允许发展下级</div>
        </el-form-item>
        <el-form-item v-if="showParent && !isEdit" label="上级代理" prop="parent_id">
          <el-select v-model="form.parent_id" clearable filterable placeholder="不选 = 一级代理" class="w-full">
            <el-option
              v-for="p in parentOptions"
              :key="p.id"
              :label="`${p.nickname || p.username} (${p.username}) · ${p.level} 级`"
              :value="p.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item v-if="showInitialBalance && !isEdit" label="初始余额" prop="initial_balance">
          <MoneyInput v-model="form.initial_balance" nullable placeholder="可留空" width="100%" />
          <div class="hint">
            <template v-if="initialBalanceHint">{{ initialBalanceHint }}</template>
            <template v-else>从我的余额转入下级（1:1），可留空。</template>
            <template v-if="myBalance !== null">我的余额 ¥{{ fmtMoney(myBalance) }}。</template>
          </div>
        </el-form-item>
        <el-form-item
          label="账号到期时间"
          prop="expire_at"
          :class="{ 'span-2': isEdit || (!showParent && !showInitialBalance) }"
        >
          <el-date-picker
            v-model="form.expire_at"
            type="datetime"
            value-format="x"
            placeholder="不填 = 永久有效"
            :shortcuts="DATE_SHORTCUTS"
            clearable
          />
        </el-form-item>
        <el-form-item label="代理能力" class="span-2">
          <div class="form-well">
            <el-checkbox-group v-if="capChoices.length" v-model="caps" class="caps-grid">
              <el-checkbox v-for="c in capChoices" :key="c" :value="c">{{ AGENT_CAP_LABEL[c] }}</el-checkbox>
            </el-checkbox-group>
            <span v-else class="muted small">没有可授予的能力</span>
          </div>
          <div v-if="capChoices.length < AGENT_CAPS.length" class="hint">只能授予你自己拥有的能力</div>
        </el-form-item>
        <el-form-item label="备注" prop="note" class="span-2">
          <el-input
            v-model="form.note"
            type="textarea"
            :rows="2"
            :maxlength="LIMITS.agent.noteMax"
            show-word-limit
            placeholder="内部备注信息（可选）"
          />
        </el-form-item>
      </div>
    </el-form>
    <el-collapse v-if="showPerms" v-model="permsOpen" class="perms-collapse">
      <el-collapse-item name="perms">
        <template #title>
          <span class="perms-title">卡种授权与单价</span>
          <span class="muted perms-sub">
            {{ perms.length ? `已勾选 ${perms.length} 个卡种` : '可选；也可创建后在「权限」中设置' }}
          </span>
        </template>
        <div v-loading="permOptionsLoading" class="perms-body">
          <p class="hint" style="margin: 0 0 10px">勾选卡种即授予制卡权限；单价留空 = 按卡种基础价。</p>
          <el-empty
            v-if="permOptionsLoaded && !permOptions.length"
            :image-size="60"
            description="没有可授权的应用 / 卡种"
          />
          <PermsEditor ref="permsEditor" v-model="perms" :options="permOptions" :ref-price-label="permRefPriceLabel" />
        </div>
      </el-collapse-item>
    </el-collapse>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="onSubmit">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.caps-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px 12px;
}
.caps-grid :deep(.el-checkbox) {
  margin-right: 0;
  height: auto;
}
.perms-collapse {
  margin-top: 6px;
  border: 1px solid var(--as-border);
  border-radius: 10px;
  overflow: hidden;
  --el-collapse-border-color: var(--as-border-subtle);
  --el-collapse-header-bg-color: var(--as-bg-subtle);
  --el-collapse-content-bg-color: var(--as-bg-card);
}
.perms-collapse :deep(.el-collapse-item__header) {
  padding: 0 14px;
  height: 44px;
}
.perms-collapse :deep(.el-collapse-item__wrap) {
  border-bottom: none;
}
.perms-collapse :deep(.el-collapse-item__content) {
  padding: 12px 14px 14px;
}
.perms-title {
  font-weight: 600;
  font-size: 13.5px;
}
.perms-sub {
  margin-left: 10px;
  font-size: 12px;
  font-weight: normal;
}
.perms-body {
  max-height: 42vh;
  overflow: auto;
  min-height: 60px;
}
@media (max-width: 640px) {
  .caps-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
