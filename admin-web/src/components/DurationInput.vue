<script setup lang="ts">
import { ref, watch } from 'vue'

/** 时长输入：v-model 为秒；null = 永久 */
const props = defineProps<{ modelValue: number | null }>()
const emit = defineEmits<{ 'update:modelValue': [value: number | null] }>()

type Unit = 60 | 3600 | 86400
const UNITS: { value: Unit; label: string }[] = [
  { value: 60, label: '分钟' },
  { value: 3600, label: '小时' },
  { value: 86400, label: '天' },
]

const permanent = ref(false)
const amount = ref(1)
const unit = ref<Unit>(86400)

function syncFromModel(v: number | null): void {
  if (v === null) {
    permanent.value = true
    return
  }
  permanent.value = false
  if (v > 0 && v % 86400 === 0) {
    unit.value = 86400
    amount.value = v / 86400
  } else if (v > 0 && v % 3600 === 0) {
    unit.value = 3600
    amount.value = v / 3600
  } else {
    unit.value = 60
    amount.value = Math.max(1, Math.round(v / 60))
  }
}

watch(
  () => props.modelValue,
  (v) => {
    const current = permanent.value ? null : amount.value * unit.value
    if (v !== current) syncFromModel(v)
  },
  { immediate: true },
)

function emitValue(): void {
  emit('update:modelValue', permanent.value ? null : Math.max(1, Math.round(amount.value || 1)) * unit.value)
}

function onAmount(v: number | null | undefined): void {
  amount.value = v ?? 1
  emitValue()
}
function onUnit(v: Unit): void {
  unit.value = v
  emitValue()
}
function onPermanent(v: string | number | boolean): void {
  permanent.value = v === true
  emitValue()
}
</script>

<template>
  <div class="duration">
    <el-input-number
      :model-value="amount"
      :min="1"
      :max="36500"
      :precision="0"
      :disabled="permanent"
      controls-position="right"
      style="width: 130px"
      @update:model-value="onAmount"
    />
    <el-select :model-value="unit" :disabled="permanent" style="width: 90px" @update:model-value="onUnit">
      <el-option v-for="u in UNITS" :key="u.value" :label="u.label" :value="u.value" />
    </el-select>
    <el-checkbox :model-value="permanent" @update:model-value="onPermanent">永久</el-checkbox>
  </div>
</template>

<style scoped>
.duration {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
