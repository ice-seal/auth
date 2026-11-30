<script setup lang="ts">
import type { CardTimeField } from '@/types'
import { type DateRange, RANGE_SHORTCUTS } from '@/utils/dateRange'
import { CARD_TIME_FIELD_OPTIONS } from '@/utils/cardFilters'

/** 卡密列表的时间筛选：现代分段胶囊（生成 / 激活）+ 自适应日期区间 */
const field = defineModel<CardTimeField>('field', { required: true })
const range = defineModel<DateRange | null>('range', { required: true })
</script>

<template>
  <div class="card-time-filter">
    <el-radio-group v-model="field" class="time-seg">
      <el-radio-button v-for="o in CARD_TIME_FIELD_OPTIONS" :key="o.value" :value="o.value">{{
        o.label
      }}</el-radio-button>
    </el-radio-group>
    <el-date-picker
      v-model="range"
      type="daterange"
      range-separator="至"
      start-placeholder="开始日期"
      end-placeholder="结束日期"
      :shortcuts="RANGE_SHORTCUTS"
      clearable
      class="time-range"
    />
  </div>
</template>

<style scoped>
.card-time-filter {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
}
.time-seg {
  flex: none;
}
.time-range {
  flex: 1;
  min-width: 210px;
}
@media (max-width: 640px) {
  .card-time-filter {
    flex-direction: column;
    align-items: stretch;
  }
  .time-range {
    min-width: 0;
    width: 100%;
  }
}
</style>
