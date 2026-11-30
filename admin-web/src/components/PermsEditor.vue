<script setup lang="ts">
import { reactive, watch } from 'vue'
import MoneyInput from './MoneyInput.vue'
import type { AgentPerm, AgentPermInput } from '@/types'
import { fmtDuration, fmtMoney } from '@/utils/format'
import type { PermAppOption, PermCardTypeOption } from './types'

/**
 * 卡种授权与单价编辑表（授权弹窗与新建代理表单共用）。
 * 按应用分组列出可授权的卡种，每行一个勾选框（= 制卡权限）和单价（元，留空 = 基础价）。
 * v-model 为勾选的行：[{ card_type_id, price }]；其中卡种不在 options 里的条目（orphans）原样保留，
 * 并可通过 orphans 传入详情以禁用行显示。
 */
const props = withDefaults(
  defineProps<{
    options: PermAppOption[]
    modelValue: AgentPermInput[]
    /** 参考价的称呼（显示 PermCardTypeOption.ref_price），例如「我的单价」；为空则不显示 */
    refPriceLabel?: string
    /** 额外的基础价（card_type_id → 分），如来自已有权限；选项自带的 base_price 优先级更低 */
    basePrices?: Record<number, number>
    /** 不在 options 里的已有授权（仅用于展示，保存时原样保留） */
    orphans?: AgentPerm[]
  }>(),
  { refPriceLabel: '', basePrices: () => ({}), orphans: () => [] },
)

const emit = defineEmits<{ 'update:modelValue': [value: AgentPermInput[]] }>()

interface TypeState {
  checked: boolean
  /** 单价（分）；null = 基础价 */
  price: number | null
}

/** card_type_id → 勾选状态与单价 */
const state = reactive<Record<number, TypeState>>({})
/** card_type_id → 基础价（分） */
const bases = reactive<Record<number, number>>({})
/** 最近一次发出的值，用于识别父组件回传（避免重建状态） */
let lastEmitted: AgentPermInput[] | null = null

function clear(obj: Record<number, unknown>): void {
  for (const k of Object.keys(obj)) delete obj[Number(k)]
}

function rebuild(): void {
  clear(state)
  clear(bases)
  for (const app of props.options) {
    for (const t of app.card_types) {
      state[t.id] = { checked: false, price: null }
      if (t.base_price !== undefined) bases[t.id] = t.base_price
    }
  }
  for (const [k, v] of Object.entries(props.basePrices)) bases[Number(k)] = v
  for (const p of props.modelValue) {
    const s = state[p.card_type_id]
    if (s) {
      s.checked = true
      s.price = p.price
    }
  }
}

watch(() => props.options, rebuild, { immediate: true })
watch(
  () => props.basePrices,
  () => {
    for (const [k, v] of Object.entries(props.basePrices)) bases[Number(k)] = v
  },
)
watch(
  () => props.modelValue,
  (v) => {
    if (v !== lastEmitted) rebuild()
  },
)

/** 按当前状态发出 v-model（按选项顺序，末尾保留不在选项中的条目） */
function sync(): void {
  const out: AgentPermInput[] = []
  for (const app of props.options) {
    for (const t of app.card_types) {
      const s = state[t.id]
      if (s?.checked) out.push({ card_type_id: t.id, price: s.price })
    }
  }
  for (const p of props.modelValue)
    if (!state[p.card_type_id]) out.push({ card_type_id: p.card_type_id, price: p.price })
  lastEmitted = out
  emit('update:modelValue', out)
}

function setChecked(id: number, v: boolean): void {
  const s = state[id]
  if (!s) return
  s.checked = v
  sync()
}

function setPrice(id: number, v: number | null): void {
  const s = state[id]
  if (!s) return
  s.price = v
  sync()
}

// ---------------------------------------------------------------- 应用级「全选 / 全不选」

const selectable = (app: PermAppOption): PermCardTypeOption[] => app.card_types.filter((t) => !t.disabled)
const checkedCount = (app: PermAppOption): number => selectable(app).filter((t) => state[t.id]?.checked).length

function allChecked(app: PermAppOption): boolean {
  const n = selectable(app).length
  return n > 0 && checkedCount(app) === n
}

function someChecked(app: PermAppOption): boolean {
  const c = checkedCount(app)
  return c > 0 && c < selectable(app).length
}

function toggleAll(app: PermAppOption, checked: boolean): void {
  for (const t of selectable(app)) {
    const s = state[t.id]
    if (s) s.checked = checked
  }
  sync()
}

function basePlaceholder(id: number): string {
  const b = bases[id]
  return b === undefined ? '基础价' : fmtMoney(b)
}

/** 校验单价下限（给下级的单价不能低于参考价，后端同样校验）；通过返回 null，否则返回提示文字 */
function validate(): string | null {
  for (const app of props.options) {
    for (const t of app.card_types) {
      const s = state[t.id]
      if (!s?.checked) continue
      const effective = s.price ?? bases[t.id]
      if (t.ref_price !== undefined && effective !== undefined && effective < t.ref_price) {
        return `${t.name} 的单价不能低于${props.refPriceLabel || '参考价'} ¥${fmtMoney(t.ref_price)}`
      }
    }
  }
  return null
}

defineExpose({ validate })
</script>

<template>
  <div class="perms-editor">
    <el-card v-for="app in options" :key="app.app_id" shadow="never" class="app-card">
      <template #header>
        <div class="app-head">
          <span class="app-name"
            >{{ app.name }} <span class="muted">({{ app.app_id }})</span></span
          >
          <el-checkbox
            v-if="selectable(app).length"
            :model-value="allChecked(app)"
            :indeterminate="someChecked(app)"
            @update:model-value="(v) => toggleAll(app, v === true)"
          >
            全选
          </el-checkbox>
        </div>
      </template>
      <div v-if="!app.card_types.length" class="muted">该应用没有可授权的卡种</div>
      <template v-else>
        <div v-for="t in app.card_types" :key="t.id" class="type-row">
          <template v-if="state[t.id]">
            <el-checkbox
              :model-value="state[t.id]!.checked"
              :disabled="t.disabled"
              class="type-check"
              @update:model-value="(v) => setChecked(t.id, v === true)"
            >
              {{ t.name }}
            </el-checkbox>
            <span class="muted meta">
              {{ fmtDuration(t.duration_seconds) }}
              <template v-if="t.prefix"> · 前缀 {{ t.prefix }}</template>
              <template v-if="bases[t.id] !== undefined"> · 基础价 ¥{{ fmtMoney(bases[t.id]) }}</template>
              <template v-if="refPriceLabel && t.ref_price !== undefined">
                · {{ refPriceLabel }} ¥{{ fmtMoney(t.ref_price) }}（下级单价不能低于此价）</template
              >
              <el-tag v-if="t.disabled" size="small" type="info">不可授权</el-tag>
            </span>
            <span class="price">
              单价
              <MoneyInput
                :model-value="state[t.id]!.price"
                nullable
                size="small"
                width="130px"
                :disabled="!state[t.id]!.checked"
                :placeholder="basePlaceholder(t.id)"
                @update:model-value="(v: number | null) => setPrice(t.id, v)"
              />
            </span>
          </template>
        </div>
      </template>
    </el-card>
    <el-card v-if="orphans.length" shadow="never" class="app-card">
      <template #header>
        <div class="app-head">
          <span class="app-name">其他已有授权 <span class="muted">（当前不可制卡，保存时原样保留）</span></span>
        </div>
      </template>
      <div v-for="p in orphans" :key="p.card_type_id" class="type-row">
        <el-checkbox :model-value="true" disabled class="type-check">{{ p.card_type_name }}</el-checkbox>
        <span class="muted meta">
          {{ p.app_name }} · 基础价 ¥{{ fmtMoney(p.base_price) }}
          <el-tag size="small" type="info">当前不可制卡</el-tag>
        </span>
        <span class="price muted">单价 {{ p.price === null ? '基础价' : `¥${fmtMoney(p.price)}` }}</span>
      </div>
    </el-card>
  </div>
</template>

<style scoped>
.app-card {
  border-radius: 10px;
  border-color: var(--as-border);
}
.app-card + .app-card {
  margin-top: 12px;
}
.app-card :deep(.el-card__header) {
  padding: 9px 14px;
  background: var(--as-bg-subtle);
  border-bottom: 1px solid var(--as-border-subtle);
}
.app-card :deep(.el-card__body) {
  padding: 4px 14px;
}
.app-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.app-name {
  font-weight: 600;
  font-size: 13.5px;
}
.type-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 42px;
  padding: 6px 0;
  flex-wrap: wrap;
}
.type-row + .type-row {
  border-top: 1px solid var(--as-border-subtle);
}
.type-check {
  min-width: 120px;
  font-weight: 500;
}
.meta {
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.price {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
</style>
