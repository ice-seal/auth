<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import MoneyInput from './MoneyInput.vue'
import { fmtMoney } from '@/utils/format'

/**
 * 余额调整（管理端：充值 / 扣回；代理端：转给下级 / 从下级撤回）。
 * 提交给 submit 的 amount 为带符号的「分」：正 = 增加对方余额，负 = 减少对方余额。
 */
const props = withDefaults(
  defineProps<{
    title: string
    /** 对方名称 */
    targetName: string
    /** 对方当前余额（分） */
    targetBalance: number
    /** 我的余额（代理端转账时显示） */
    myBalance?: number | null
    plusLabel?: string
    minusLabel?: string
    submit: (amount: number, note: string) => Promise<void>
  }>(),
  { myBalance: null, plusLabel: '充值', minusLabel: '扣回' },
)

const visible = defineModel<boolean>({ required: true })

const form = reactive<{ direction: string; amount: number | null; note: string }>({
  direction: 'plus',
  amount: null,
  note: '',
})
const saving = ref(false)

watch(
  visible,
  (v) => {
    if (v) Object.assign(form, { direction: 'plus', amount: null, note: '' })
  },
  { immediate: true },
)

const signed = computed(() => (form.amount ?? 0) * (form.direction === 'plus' ? 1 : -1))
const afterTarget = computed(() => props.targetBalance + signed.value)
const afterMine = computed(() => (props.myBalance === null ? null : props.myBalance - signed.value))

async function onSubmit(): Promise<void> {
  if (!form.amount || form.amount <= 0) {
    ElMessage.error('请输入大于 0 的金额')
    return
  }
  if (afterTarget.value < 0) {
    ElMessage.error(`${props.minusLabel}后对方余额不能为负`)
    return
  }
  if (afterMine.value !== null && afterMine.value < 0) {
    ElMessage.error('我的余额不足')
    return
  }
  saving.value = true
  try {
    await props.submit(signed.value, form.note.trim())
    visible.value = false
  } catch {
    /* http 层已提示 */
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog v-model="visible" :title="title" width="460px" append-to-body :close-on-click-modal="false">
    <div class="dialog-ctx">
      <span class="dialog-ctx-label">目标代理</span>
      <span class="fixed-app">{{ targetName }}</span>
    </div>

    <el-form label-position="top">
      <el-form-item label="操作类型">
        <el-radio-group
          class="dir-seg"
          :model-value="form.direction"
          @update:model-value="(v) => (form.direction = String(v))"
        >
          <el-radio-button value="plus">{{ plusLabel }}</el-radio-button>
          <el-radio-button value="minus">{{ minusLabel }}</el-radio-button>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="变动金额（元）" required>
        <MoneyInput v-model="form.amount" nullable :min="0" placeholder="0.00" width="100%" />
      </el-form-item>
      <el-form-item label="备注（可选）">
        <el-input v-model="form.note" maxlength="100" placeholder="如：线下打款充值 / 误充扣回" />
      </el-form-item>
    </el-form>

    <div class="ledger">
      <div class="ledger-row">
        <span class="muted">对方余额</span>
        <span class="ledger-val num">
          <span>¥{{ fmtMoney(targetBalance) }}</span>
          <template v-if="form.amount">
            <span class="ledger-arrow">→</span>
            <b :class="afterTarget < 0 ? 'money-neg' : form.direction === 'plus' ? 'money-pos' : ''"
              >¥{{ fmtMoney(afterTarget) }}</b
            >
          </template>
        </span>
      </div>
      <div v-if="myBalance !== null" class="ledger-row">
        <span class="muted">我的余额</span>
        <span class="ledger-val num">
          <span>¥{{ fmtMoney(myBalance) }}</span>
          <template v-if="form.amount && afterMine !== null">
            <span class="ledger-arrow">→</span>
            <b :class="afterMine < 0 ? 'money-neg' : ''">{{ '¥' + fmtMoney(afterMine) }}</b>
          </template>
        </span>
      </div>
    </div>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button :type="form.direction === 'plus' ? 'primary' : 'danger'" :loading="saving" @click="onSubmit">
        确定{{ form.direction === 'plus' ? plusLabel : minusLabel }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.dir-seg {
  width: 100%;
  display: flex;
}
.dir-seg :deep(.el-radio-button) {
  flex: 1;
}
.dir-seg :deep(.el-radio-button__inner) {
  width: 100%;
}
.ledger {
  margin-top: 6px;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ledger-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
}
.ledger-val {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ledger-arrow {
  color: var(--el-text-color-placeholder);
}
</style>
