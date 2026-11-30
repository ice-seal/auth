<script setup lang="ts" generic="T extends number | null">
/**
 * el-input-number 的类型安全包装：v-model 绑定 number（或 number | null）。
 * 清空时：nullable → null，否则回落到 min（未设置则 0）。
 */
const props = withDefaults(
  defineProps<{
    modelValue: T
    min?: number
    max?: number
    step?: number
    precision?: number
    nullable?: boolean
    placeholder?: string
    disabled?: boolean
    size?: 'large' | 'default' | 'small'
    width?: string
  }>(),
  {
    min: Number.MIN_SAFE_INTEGER,
    max: Number.MAX_SAFE_INTEGER,
    step: 1,
    precision: 0,
    nullable: false,
    placeholder: '',
    disabled: false,
    size: 'default',
    width: '160px',
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: T] }>()

function onChange(v: number | null | undefined): void {
  if (v === null || v === undefined || Number.isNaN(v)) {
    const fallback = props.min > Number.MIN_SAFE_INTEGER ? props.min : 0
    emit('update:modelValue', (props.nullable ? null : fallback) as T)
    return
  }
  emit('update:modelValue', v as T)
}
</script>

<template>
  <el-input-number
    :model-value="modelValue ?? undefined"
    :min="min"
    :max="max"
    :step="step"
    :precision="precision"
    :disabled="disabled"
    :size="size"
    :placeholder="placeholder"
    controls-position="right"
    :style="{ width }"
    @update:model-value="onChange"
  />
</template>
