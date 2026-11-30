<script setup lang="ts">
import { LIMITS } from '@limits'
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import { Key, Wallet } from '@element-plus/icons-vue'
import PageHeader from '@/components/PageHeader.vue'
import KeysResultDialog from '@/components/KeysResultDialog.vue'
import NumberInput from '@/components/NumberInput.vue'
import { exportBatch, listMyApps, makeCards } from '@/api/agent'
import { useAgentMeStore } from '@/stores/agentMe'
import type { AgentAppOption, AgentCardTypeOption, MakeCardsResult } from '@/types'
import { fmtDuration, fmtMoney } from '@/utils/format'

const router = useRouter()
const meStore = useAgentMeStore()

const apps = ref<AgentAppOption[]>([])
const loading = ref(false)

const formRef = ref<FormInstance>()
const form = reactive<{ app_id: string; card_type_id: number | null; count: number; note: string }>({
  app_id: '',
  card_type_id: null,
  count: 10,
  note: '',
})
const rules: FormRules = {
  app_id: [{ required: true, message: '请选择应用', trigger: 'change' }],
  card_type_id: [{ required: true, message: '请选择卡种', trigger: 'change' }],
  count: [{ required: true, message: '请输入数量', trigger: 'change' }],
}

const currentApp = computed(() => apps.value.find((a) => a.app_id === form.app_id) ?? null)
const cardTypes = computed<AgentCardTypeOption[]>(() => currentApp.value?.card_types ?? [])
const cardType = computed(() => cardTypes.value.find((t) => t.id === form.card_type_id) ?? null)
const totalCost = computed(() => (cardType.value ? cardType.value.price * form.count : 0))
const balance = computed(() => meStore.me?.balance ?? 0)
const insufficient = computed(() => totalCost.value > balance.value)
const QUICK = [10, 50, 100, 500]

function onAppChange(appId: string): void {
  form.app_id = appId
  form.card_type_id = currentApp.value?.card_types[0]?.id ?? null
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const [list] = await Promise.all([listMyApps(), meStore.refresh()])
    apps.value = list
    if (!form.app_id && list.length) onAppChange(list[0]!.app_id)
  } catch {
    /* http 层已提示 */
  } finally {
    loading.value = false
  }
}
onMounted(load)

// ---------------------------------------------------------------- 提交

const submitting = ref(false)
const result = ref<MakeCardsResult | null>(null)
const resultVisible = ref(false)

async function submit(): Promise<void> {
  if (submitting.value) return // 确认框弹出前的刷新期间再点一次，不叠第二个确认框
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid || !cardType.value || form.card_type_id === null) return
  submitting.value = true
  try {
    // 确认前重新取一次余额和我的单价：页面开着的时候上级可能调过价，确认框里的金额要和实际扣费一致
    const [list] = await Promise.all([listMyApps(), meStore.refresh()])
    apps.value = list
  } catch {
    submitting.value = false
    return /* http 层已提示 */
  }
  if (!cardType.value) {
    submitting.value = false
    ElMessage.error('这个卡种已经不能制卡了，请重新选择')
    return
  }
  if (insufficient.value) {
    submitting.value = false
    ElMessage.error(`余额不足：需要 ¥${fmtMoney(totalCost.value)}，当前余额 ¥${fmtMoney(balance.value)}`)
    return
  }
  try {
    await ElMessageBox.confirm(
      `将制作「${currentApp.value?.name} / ${cardType.value.name}」${form.count} 张，单价 ¥${fmtMoney(cardType.value.price)}，` +
        `共扣除 ¥${fmtMoney(totalCost.value)}。当前余额 ¥${fmtMoney(balance.value)}，制卡后余额 ¥${fmtMoney(balance.value - totalCost.value)}。`,
      '确认制卡',
      { type: 'warning', confirmButtonText: '确认制卡', cancelButtonText: '取消' },
    )
  } catch {
    submitting.value = false
    return
  }
  try {
    const r = await makeCards({
      app_id: form.app_id,
      card_type_id: form.card_type_id,
      count: form.count,
      note: form.note.trim() || undefined,
    })
    result.value = r
    resultVisible.value = true
    meStore.setBalance(r.balance)
  } catch {
    /* http 层已提示（余额不足 / 无权限等） */
  } finally {
    submitting.value = false
  }
}

function download(): Promise<void> {
  return exportBatch(result.value?.batch_id ?? '')
}
</script>

<template>
  <div v-loading="loading">
    <PageHeader title="制卡" description="选应用与卡种、填数量，按我的单价从余额扣费；制卡成功后可复制或下载卡密。" />

    <el-empty v-if="!loading && !apps.length" description="你还没有任何应用的制卡权限，请联系上级开通" />
    <div v-else class="make-grid">
      <el-card shadow="never" header="制卡信息">
        <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
          <el-form-item label="应用" prop="app_id">
            <el-select
              :model-value="form.app_id"
              placeholder="选择应用"
              class="w-full"
              @update:model-value="onAppChange"
            >
              <el-option v-for="a in apps" :key="a.app_id" :label="a.name" :value="a.app_id">
                <span>{{ a.name }}</span>
                <span class="muted mono opt-meta">{{ a.app_id }}</span>
              </el-option>
            </el-select>
          </el-form-item>
          <el-form-item label="卡种" prop="card_type_id">
            <el-select
              v-model="form.card_type_id"
              placeholder="选择卡种"
              class="w-full"
              no-data-text="该应用没有可用卡种"
            >
              <el-option v-for="t in cardTypes" :key="t.id" :label="t.name" :value="t.id">
                <span>{{ t.name }}</span>
                <span class="muted opt-meta"
                  >{{ fmtDuration(t.duration_seconds) }}<template v-if="t.points > 0"> · {{ t.points }} 点</template> ·
                  ¥{{ fmtMoney(t.price) }}</span
                >
              </el-option>
            </el-select>
            <div v-if="cardType" class="spec-strip w-full">
              <span
                >时长 <b>{{ fmtDuration(cardType.duration_seconds) }}</b></span
              >
              <span v-if="cardType.points > 0"
                >点数 <b>{{ cardType.points }} 点</b></span
              >
              <span
                >我的单价 <b>¥{{ fmtMoney(cardType.price) }}</b></span
              >
              <span v-if="cardType.prefix"
                >卡号前缀 <code class="mono">{{ cardType.prefix }}-</code></span
              >
            </div>
          </el-form-item>
          <el-form-item label="数量" prop="count">
            <div class="count-row">
              <NumberInput v-model="form.count" :min="1" :max="LIMITS.cards.agentGenerateMax" width="144px" />
              <el-button-group size="small">
                <el-button
                  v-for="n in QUICK"
                  :key="n"
                  :type="form.count === n ? 'primary' : 'default'"
                  :plain="form.count !== n"
                  @click="form.count = n"
                  >{{ n }}</el-button
                >
              </el-button-group>
              <span class="muted small">单次 1 - 1000 张</span>
            </div>
          </el-form-item>
          <el-form-item label="备注" prop="note">
            <el-input v-model="form.note" placeholder="可选，如客户名或发货批次" :maxlength="LIMITS.cards.noteMax" />
          </el-form-item>
        </el-form>
      </el-card>

      <aside class="summary panel">
        <div class="sum-head">
          <div class="sum-title">
            <el-icon><Wallet /></el-icon>费用小结
          </div>
          <el-tag size="small" type="primary" effect="light">实时核算</el-tag>
        </div>
        <div v-if="currentApp || cardType" class="sum-row">
          <span class="muted">应用 / 卡种</span>
          <span class="sum-spec"
            >{{ currentApp?.name || '-' }}<template v-if="cardType"> · {{ cardType.name }}</template></span
          >
        </div>
        <div class="sum-row">
          <span class="muted">我的单价</span><span class="mono">¥{{ fmtMoney(cardType?.price ?? 0) }}</span>
        </div>
        <div class="sum-row">
          <span class="muted">制卡数量</span><span class="mono">× {{ form.count }} 张</span>
        </div>
        <div class="sum-total">
          <span>本次合计</span>
          <span class="total mono" :class="{ 'money-neg': insufficient }">¥{{ fmtMoney(totalCost) }}</span>
        </div>
        <div class="sum-row">
          <span class="muted">当前余额</span><span class="mono">¥{{ fmtMoney(balance) }}</span>
        </div>
        <div class="sum-row">
          <span class="muted">制卡后预计余额</span>
          <span class="after-bal mono" :class="insufficient ? 'neg' : 'pos'">¥{{ fmtMoney(balance - totalCost) }}</span>
        </div>
        <el-alert
          v-if="insufficient"
          type="error"
          :closable="false"
          show-icon
          title="余额不足，请联系上级充值"
          class="sum-alert"
        />
        <el-button
          type="primary"
          size="large"
          class="w-full submit-btn"
          :icon="Key"
          :loading="submitting"
          :disabled="!cardType || insufficient"
          @click="submit"
          >立即制卡</el-button
        >
        <el-button text class="w-full" @click="router.push('/agent/cards')">查看我的卡密 →</el-button>
      </aside>
    </div>

    <KeysResultDialog
      v-if="result"
      v-model="resultVisible"
      :title="`制卡成功：${result.keys.length} 张（批次 ${result.batch_id}）`"
      :description="`本次扣除 ¥${fmtMoney(result.cost)}，剩余余额 ¥${fmtMoney(result.balance)}`"
      :keys="result.keys"
      :download="download"
    />
  </div>
</template>

<style scoped>
.make-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 348px;
  gap: 20px;
  align-items: start;
  max-width: 1080px;
}
.opt-meta {
  float: right;
  margin-left: 16px;
  font-size: 12px;
}
.spec-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-top: 8px;
  padding: 9px 12px;
  border-radius: 8px;
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border-subtle);
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}
.spec-strip b {
  color: var(--el-text-color-primary);
  font-weight: 600;
}
.count-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.summary {
  padding: 22px;
  display: grid;
  gap: 12px;
  position: sticky;
  top: 0;
}
.sum-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--as-border-subtle);
}
.sum-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-family: var(--as-font-display);
  font-weight: 600;
  font-size: 15px;
}
.sum-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  font-size: 13px;
}
.sum-spec {
  font-weight: 500;
  color: var(--el-text-color-primary);
  text-align: right;
}
.sum-total {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  padding: 14px 0;
  margin: 4px 0;
  border-top: 1px dashed var(--as-border);
  border-bottom: 1px dashed var(--as-border);
  font-weight: 600;
  font-size: 14px;
}
.total {
  font-family: var(--as-font-display);
  font-size: 26px;
  font-weight: 700;
  color: var(--el-color-primary);
  letter-spacing: -0.025em;
}
.after-bal {
  padding: 2px 8px;
  border-radius: 6px;
  font-weight: 600;
}
.after-bal.pos {
  background: var(--el-color-success-light-9);
  color: var(--el-color-success);
}
.after-bal.neg {
  background: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
}
.sum-alert {
  margin: 4px 0;
}
.submit-btn {
  margin-top: 4px;
  height: 42px;
  font-weight: 600;
}
.summary .el-button + .el-button {
  margin-left: 0;
}
@media (max-width: 960px) {
  .make-grid {
    grid-template-columns: 1fr;
  }
  .summary {
    position: static;
  }
}
</style>
