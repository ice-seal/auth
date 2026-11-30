<script setup lang="ts">
import { LIMITS } from '@limits'
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import NumberInput from '@/components/NumberInput.vue'
import { bulkAddTime, listCardTypes } from '@/api/admin'
import { useAppsStore } from '@/stores/apps'
import type { BulkAddTimeScope, CardType } from '@/types'
import { fmtDuration } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'
import { parseKeys } from './parseKeys'

/**
 * 卡密管理页的「批量补时」弹窗（按卡种 / 全部未到期 / 粘贴列表）。
 * 打开时按页面当前的筛选预填：粘贴了卡密就默认「粘贴卡密列表」，选了卡种就默认「指定卡种」。
 */
const props = defineProps<{
  /** 当前应用 */
  appId: string
  appName: string
  /** 页面上粘贴的卡密筛选（没有则为空数组） */
  keys: string[]
  /** 页面上的卡种筛选 */
  cardTypeId: number | undefined
}>()

const visible = defineModel<boolean>({ required: true })

const emit = defineEmits<{
  /** 补时已执行（页面应刷新列表） */
  done: []
}>()

const appsStore = useAppsStore()

const addTimeSaving = ref(false)
const addTimeForm = reactive<{
  app_id: string
  scope: BulkAddTimeScope
  card_type_id: number | null
  amount: number
  unit: number
  keys: string
  include_expired: boolean
}>({
  app_id: '',
  scope: 'type',
  card_type_id: null,
  amount: 1,
  unit: 24,
  keys: '',
  include_expired: false,
})
const addTimeTypes = ref<CardType[]>([])
watch(visible, (v) => {
  if (!v) return
  Object.assign(addTimeForm, {
    app_id: props.appId,
    scope: props.keys.length ? 'keys' : typeof props.cardTypeId === 'number' ? 'type' : 'active',
    card_type_id: typeof props.cardTypeId === 'number' ? props.cardTypeId : null,
    keys: props.keys.join('\n'),
  })
  loadAddTimeTypes(addTimeForm.app_id)
})
async function loadAddTimeTypes(appId: string): Promise<void> {
  addTimeTypes.value = []
  if (!appId) return
  try {
    addTimeTypes.value = await listCardTypes(appId)
    if (!addTimeTypes.value.some((t) => t.id === addTimeForm.card_type_id))
      addTimeForm.card_type_id = addTimeTypes.value[0]?.id ?? null
  } catch {
    /* http 层已提示 */
  }
}
const addTimeHours = computed(() => addTimeForm.amount * addTimeForm.unit)
/** 上限与服务端共用（±87600 小时 = 10 年；按天输入就是 ±3650 天） */
const ADD_TIME_MAX_HOURS = LIMITS.cards.addTimeHoursAbsMax
const addTimeMax = computed(() => Math.floor(ADD_TIME_MAX_HOURS / addTimeForm.unit))
async function doAddTime(): Promise<void> {
  if (!addTimeHours.value) {
    ElMessage.warning('时长不能为 0')
    return
  }
  if (Math.abs(addTimeHours.value) > ADD_TIME_MAX_HOURS) {
    ElMessage.warning(`一次最多增减 ${ADD_TIME_MAX_HOURS / 24} 天（${ADD_TIME_MAX_HOURS} 小时）`)
    return
  }
  if (addTimeForm.scope === 'type' && addTimeForm.card_type_id === null) {
    ElMessage.warning('请选择卡种')
    return
  }
  const keys = addTimeForm.scope === 'keys' ? parseKeys(addTimeForm.keys, 5000) : []
  if (addTimeForm.scope === 'keys' && !keys.length) {
    ElMessage.warning('请粘贴卡密')
    return
  }
  const target =
    addTimeForm.scope === 'keys'
      ? `粘贴的 ${keys.length} 张卡`
      : addTimeForm.scope === 'type'
        ? `卡种「${addTimeTypes.value.find((t) => t.id === addTimeForm.card_type_id)?.name}」下全部${addTimeForm.include_expired ? '' : '未到期的'}卡`
        : `「${appsStore.nameOf(addTimeForm.app_id)}」下全部${addTimeForm.include_expired ? '已激活' : '未到期'}的卡`
  const h = addTimeHours.value
  if (
    !(await confirmAction(
      `给${target}${h > 0 ? '增加' : '减少'} ${fmtDuration(Math.abs(h) * 3600)}？永久卡不受影响，冻结中的卡加到冻结剩余上。`,
      { danger: h < 0 },
    ))
  )
    return
  addTimeSaving.value = true
  try {
    const r = await bulkAddTime({
      app_id: addTimeForm.app_id,
      scope: addTimeForm.scope,
      hours: h,
      card_type_id: addTimeForm.scope === 'type' ? (addTimeForm.card_type_id ?? undefined) : undefined,
      keys: addTimeForm.scope === 'keys' ? keys.join('\n') : undefined,
      include_expired: addTimeForm.include_expired,
    })
    ElMessage.success(`匹配 ${r.matched} 张，已处理 ${r.affected} 张`)
    visible.value = false
    emit('done')
  } catch {
    /* http 层已提示 */
  } finally {
    addTimeSaving.value = false
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="批量补时" width="600px" :close-on-click-modal="false">
    <div class="dialog-ctx">
      <span class="dialog-ctx-label">目标应用</span>
      <span class="fixed-app">{{ appName }}</span>
      <span class="muted mono small">{{ appId }}</span>
    </div>
    <el-form label-position="top">
      <el-form-item label="作用范围">
        <el-radio-group v-model="addTimeForm.scope" class="seg-full">
          <el-radio-button value="type">指定卡种</el-radio-button>
          <el-radio-button value="active">全部已激活卡</el-radio-button>
          <el-radio-button value="keys">粘贴卡密列表</el-radio-button>
        </el-radio-group>
      </el-form-item>
      <el-form-item v-if="addTimeForm.scope === 'type'" label="目标卡种">
        <el-select v-model="addTimeForm.card_type_id" class="w-full" placeholder="选择卡种">
          <el-option
            v-for="t in addTimeTypes"
            :key="t.id"
            :label="t.enabled ? t.name : `${t.name}（已停用）`"
            :value="t.id"
          />
        </el-select>
      </el-form-item>
      <el-form-item v-if="addTimeForm.scope === 'keys'" label="卡密列表（最多 5000 个）">
        <el-input v-model="addTimeForm.keys" type="textarea" :rows="6" class="mono" placeholder="每行一个卡密" />
      </el-form-item>
      <el-form-item v-else>
        <div class="toggle-tile">
          <div class="toggle-tile-meta">
            <span class="toggle-tile-title">包含已到期的卡密</span>
            <span class="toggle-tile-desc">默认仅给尚未到期的卡密补时</span>
          </div>
          <el-switch v-model="addTimeForm.include_expired" />
        </div>
      </el-form-item>
      <el-form-item label="增减时长">
        <div class="duration-row">
          <NumberInput v-model="addTimeForm.amount" :min="-addTimeMax" :max="addTimeMax" width="100%" />
          <el-select v-model="addTimeForm.unit" class="duration-unit">
            <el-option label="小时" :value="1" />
            <el-option label="天" :value="24" />
          </el-select>
        </div>
        <div class="hint">
          正数增加、负数减少。服务器故障补偿用「全部已激活卡」；永久卡不受影响，冻结中的卡加到冻结剩余时长上。
        </div>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="addTimeSaving" @click="doAddTime">执行</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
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
.duration-row {
  display: flex;
  gap: 10px;
  width: 100%;
}
.duration-unit {
  width: 116px;
  flex-shrink: 0;
}
</style>
