<script setup lang="ts">
import { LIMITS } from '@limits'
import { reactive, ref, watch } from 'vue'
import type { FormInstance, FormRules } from 'element-plus'
import NumberInput from '@/components/NumberInput.vue'
import { generateCards, listCardTypes } from '@/api/admin'
import type { CardType, GenerateCardsResult } from '@/types'
import { fmtDuration, fmtMoney } from '@/utils/format'

/** 卡密管理页的「生成卡密」弹窗：生成成功后把结果交给页面（关闭弹窗、显示结果、把列表切到新批次由页面做） */
const props = defineProps<{
  /** 当前应用 */
  appId: string
  appName: string
}>()

const visible = defineModel<boolean>({ required: true })

const emit = defineEmits<{
  generated: [result: GenerateCardsResult]
}>()

const genSaving = ref(false)
const genFormRef = ref<FormInstance>()
const genForm = reactive<{ app_id: string; card_type_id: number | null; count: number; note: string }>({
  app_id: '',
  card_type_id: null,
  count: 10,
  note: '',
})
const genTypes = ref<CardType[]>([])
const genTypesLoading = ref(false)
const genRules: FormRules = {
  card_type_id: [{ required: true, message: '请选择卡种', trigger: 'change' }],
  count: [{ required: true, message: '请输入数量', trigger: 'change' }],
}

async function loadGenTypes(appId: string): Promise<void> {
  genTypes.value = []
  genForm.card_type_id = null
  if (!appId) return
  genTypesLoading.value = true
  try {
    genTypes.value = (await listCardTypes(appId)).filter((t) => t.enabled)
    genForm.card_type_id = genTypes.value[0]?.id ?? null
  } catch {
    /* http 层已提示 */
  } finally {
    genTypesLoading.value = false
  }
}

watch(visible, (v) => {
  if (!v) return
  Object.assign(genForm, { app_id: props.appId, count: 10, note: '' })
  genFormRef.value?.clearValidate()
  loadGenTypes(genForm.app_id)
})

async function doGenerate(): Promise<void> {
  const valid = await genFormRef.value?.validate().catch(() => false)
  if (!valid || genForm.card_type_id === null) return
  genSaving.value = true
  try {
    const r = await generateCards({
      app_id: genForm.app_id,
      card_type_id: genForm.card_type_id,
      count: genForm.count,
      note: genForm.note.trim() || undefined,
    })
    emit('generated', r)
  } catch {
    /* http 层已提示 */
  } finally {
    genSaving.value = false
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="生成卡密" width="560px" :close-on-click-modal="false">
    <div class="dialog-ctx">
      <span class="dialog-ctx-label">所属应用</span>
      <span class="fixed-app">{{ appName }}</span>
      <span class="muted mono small">{{ appId }}</span>
    </div>
    <el-form ref="genFormRef" :model="genForm" :rules="genRules" label-position="top">
      <div class="form-grid">
        <el-form-item label="卡种" prop="card_type_id" class="span-2">
          <el-select
            v-model="genForm.card_type_id"
            :loading="genTypesLoading"
            placeholder="选择卡种"
            class="w-full"
            no-data-text="该应用没有启用的卡种，请先到「卡种管理」创建"
          >
            <el-option
              v-for="t in genTypes"
              :key="t.id"
              :label="`${t.name} · ${fmtDuration(t.duration_seconds)}${(t.points ?? 0) > 0 ? ` · ${t.points} 点` : ''} · ¥${fmtMoney(t.price)}${(t.max_devices ?? 1) > 1 ? ` · ${t.max_devices} 台设备` : ''}`"
              :value="t.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="生成数量（1 - 5000）" prop="count">
          <NumberInput v-model="genForm.count" :min="1" :max="LIMITS.cards.generateMax" width="100%" />
        </el-form-item>
        <el-form-item label="批次备注（可选）" prop="note">
          <el-input v-model="genForm.note" placeholder="如：某渠道 11 月批次" :maxlength="LIMITS.cards.noteMax" />
        </el-form-item>
      </div>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="genSaving" @click="doGenerate">生成</el-button>
    </template>
  </el-dialog>
</template>
