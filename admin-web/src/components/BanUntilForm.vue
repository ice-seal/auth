<script setup lang="ts">
import { LIMITS } from '@limits'
import { ref, watch } from 'vue'
import { DATE_SHORTCUTS } from '@/utils/format'
import type { BanUntilValue } from './types'

/**
 * 封禁期限选择（由 utils/cardActions 在确认框中渲染）。
 * until：永久 → null；期限 → 所选到期时间（Unix 毫秒，未选时为 undefined）。
 * note 为可选的封禁原因（已去首尾空白，空串 = 未填）。
 */
const props = withDefaults(defineProps<{ message: string; allowFreeze?: boolean }>(), { allowFreeze: true })
const emit = defineEmits<{ change: [value: BanUntilValue] }>()

const mode = ref<'forever' | 'until'>('forever')
const until = ref<number | null>(null)
const note = ref('')
const freeze = ref(false)

watch(
  [mode, until, note, freeze],
  () =>
    emit('change', {
      until: mode.value === 'forever' ? null : until.value === null ? undefined : Number(until.value),
      note: note.value.trim(),
      freeze: freeze.value,
    }),
  { immediate: true },
)

const disabledDate = (d: Date): boolean => d.getTime() < new Date().setHours(0, 0, 0, 0)
</script>

<template>
  <div class="ban-form">
    <p class="msg">{{ props.message }}</p>
    <el-radio-group v-model="mode" class="seg-full">
      <el-radio-button value="forever">永久封禁</el-radio-button>
      <el-radio-button value="until">期限封禁</el-radio-button>
    </el-radio-group>
    <div v-if="mode === 'until'" class="picker">
      <el-date-picker
        v-model="until"
        type="datetime"
        value-format="x"
        placeholder="选择封禁到期时间"
        :shortcuts="DATE_SHORTCUTS"
        :disabled-date="disabledDate"
        style="width: 100%"
      />
      <div class="hint">到期后自动解封</div>
    </div>
    <div v-if="props.allowFreeze" class="form-well freeze-well">
      <el-checkbox v-model="freeze">封禁期间不计时，解封补时间（封禁同时冻结，解封自动解冻）</el-checkbox>
    </div>
    <el-input
      v-model="note"
      class="note"
      type="textarea"
      :rows="2"
      :maxlength="LIMITS.remarkMax"
      show-word-limit
      placeholder="封禁原因（可选）"
    />
  </div>
</template>

<style scoped>
.msg {
  margin: 0 0 12px;
  font-size: 13.5px;
  color: var(--el-text-color-primary);
}
.seg-full {
  width: 100%;
  display: flex;
}
.seg-full :deep(.el-radio-button) {
  flex: 1;
}
.seg-full :deep(.el-radio-button__inner) {
  width: 100%;
}
.picker {
  margin-top: 10px;
}
.freeze-well {
  margin-top: 10px;
  padding: 8px 12px;
}
.freeze-well :deep(.el-checkbox) {
  height: auto;
  white-space: normal;
  align-items: flex-start;
}
.freeze-well :deep(.el-checkbox__label) {
  line-height: 1.45;
}
.note {
  margin-top: 10px;
}
</style>
