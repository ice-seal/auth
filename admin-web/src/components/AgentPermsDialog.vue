<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import PermsEditor from './PermsEditor.vue'
import type { AgentPerm, AgentPermInput } from '@/types'
import type { PermAppOption } from './types'

/**
 * 授权与单价合一。按应用分组列出可授权的卡种，每行一个勾选框（= 制卡权限）和单价（元，留空 = 基础价）。
 * 提交时提交勾选的行：[{ card_type_id, price }]，全量替换。
 * 已有授权中卡种不在可选项内的（如上级已失去该卡种授权），原样保留在提交里，并以禁用行显示。
 * 表格本体抽到 PermsEditor（新建代理表单共用）。
 */
const props = withDefaults(
  defineProps<{
    /** 代理名称（标题用） */
    agentName: string
    /** 参考价的称呼（显示 PermCardTypeOption.ref_price），例如「我的单价」；为空则不显示 */
    refPriceLabel?: string
    loadOptions: () => Promise<PermAppOption[]>
    loadPerms: () => Promise<AgentPerm[]>
    save: (perms: AgentPermInput[]) => Promise<void>
  }>(),
  { refPriceLabel: '' },
)

const visible = defineModel<boolean>({ required: true })

const loading = ref(false)
const saving = ref(false)
const options = ref<PermAppOption[]>([])
/** 勾选的授权（含不在 options 里的已有授权，原样保留） */
const perms = ref<AgentPermInput[]>([])
/** card_type_id → 基础价（分），来自已有权限 */
const basePrices = ref<Record<number, number>>({})
/** 已有授权中卡种不在 options 里的：不可编辑，提交时原样保留（全量替换语义下避免误删） */
const orphans = ref<AgentPerm[]>([])
const editorRef = ref<InstanceType<typeof PermsEditor>>()

async function init(): Promise<void> {
  loading.value = true
  try {
    const [opts, existing] = await Promise.all([props.loadOptions(), props.loadPerms()])
    const ids = new Set(opts.flatMap((a) => a.card_types.map((t) => t.id)))
    options.value = opts
    basePrices.value = Object.fromEntries(existing.map((p) => [p.card_type_id, p.base_price]))
    orphans.value = existing.filter((p) => !ids.has(p.card_type_id))
    perms.value = existing.map((p) => ({ card_type_id: p.card_type_id, price: p.price }))
  } catch {
    visible.value = false
  } finally {
    loading.value = false
  }
}

watch(
  visible,
  (v) => {
    if (v) init()
  },
  { immediate: true },
)

const grantedCount = computed(() => perms.value.length)

async function submit(): Promise<void> {
  const err = editorRef.value?.validate() ?? null
  if (err) {
    ElMessage.warning(err)
    return
  }
  saving.value = true
  try {
    await props.save(perms.value)
    ElMessage.success('授权与单价已保存')
    visible.value = false
  } catch {
    /* http 层已提示 */
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="授权与单价" width="780px" append-to-body :close-on-click-modal="false">
    <div class="dialog-ctx">
      <span class="dialog-ctx-label">目标代理</span>
      <span class="fixed-app">{{ agentName }}</span>
      <el-tag size="small" type="primary" effect="light" round class="ctx-tag">已授权 {{ grantedCount }} 个卡种</el-tag>
    </div>
    <div v-loading="loading" class="perms">
      <p class="hint" style="margin: 0 0 12px">
        勾选卡种即授予该代理制卡权限；单价留空 = 按卡种基础价。制卡扣费按此单价计算。
      </p>
      <el-empty v-if="!loading && !options.length && !orphans.length" description="没有可授权的应用 / 卡种" />
      <PermsEditor
        ref="editorRef"
        v-model="perms"
        :options="options"
        :ref-price-label="refPriceLabel"
        :base-prices="basePrices"
        :orphans="orphans"
      />
    </div>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="loading" @click="submit">保存授权</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.ctx-tag {
  margin-left: auto;
}
.perms {
  max-height: 58vh;
  overflow: auto;
  min-height: 120px;
}
</style>
