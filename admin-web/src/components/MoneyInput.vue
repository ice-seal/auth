<script setup lang="ts" generic="T extends number | null">
import { computed } from 'vue'

/**
 * 金额输入：界面以「元」（两位小数）输入，v-model 为「分」（整数）。
 * nullable 时可清空，清空后为 null（v-model 绑定的类型需允许 null）。
 */
const props = withDefaults(
  defineProps<{
    modelValue: T
    /** 最小值（元） */
    min?: number
    /** 最大值（元） */
    max?: number
    nullable?: boolean
    placeholder?: string
    disabled?: boolean
    size?: 'large' | 'default' | 'small'
    width?: string
  }>(),
  { min: 0, max: 1_000_000, nullable: false, placeholder: '', disabled: false, size: 'default', width: '180px' },
)

const emit = defineEmits<{ 'update:modelValue': [value: T] }>()

const yuan = computed(() =>
  props.modelValue === null || props.modelValue === undefined ? undefined : Number(props.modelValue) / 100,
)

function onChange(v: number | null | undefined): void {
  if (v === null || v === undefined || Number.isNaN(v)) {
    emit('update:modelValue', (props.nullable ? null : 0) as T)
    return
  }
  emit('update:modelValue', Math.round(v * 100) as T)
}
</script>

<template>
  <span class="money-input" :style="{ width }">
    <el-input-number
      :model-value="yuan"
      :min="min"
      :max="max"
      :precision="2"
      :step="1"
      :disabled="disabled"
      :size="size"
      :placeholder="placeholder"
      controls-position="right"
      class="money-number"
      @update:model-value="onChange"
    />
    <span class="unit">元</span>
  </span>
</template>

<style scoped>
.money-input {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 100%;
}
.money-number {
  flex: 1;
  min-width: 0;
  width: 100%;
}
.unit {
  flex: none;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
</style>
