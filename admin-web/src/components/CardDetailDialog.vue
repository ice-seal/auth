<script setup lang="ts">
import { LIMITS } from '@limits'
import { reactive, ref, watch } from 'vue'
import { ElMessage, ElTableColumn } from 'element-plus'
import CardDetailDevices from './card-detail/CardDetailDevices.vue'
import CardDetailHero from './card-detail/CardDetailHero.vue'
import CardDetailInfo from './card-detail/CardDetailInfo.vue'
import CardDetailLogs from './card-detail/CardDetailLogs.vue'
import type {
  Card,
  CardDataInput,
  CardDataItem,
  LogEntry,
  PageQuery,
  Paged,
  RebindCardInput,
  RebindCardResult,
  UnbindDeviceInput,
  UnbindDeviceResult,
} from '@/types'
import { fmtTime } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'

/**
 * 卡密详情弹窗（管理端 / 代理端共用）；底部其余操作按钮通过 #footer 插槽提供。
 * 各块的显示在 card-detail/ 下的子组件里（顶部卡号区、详情网格、设备表、操作记录表）；这里管弹窗、标签页和数据的加载。
 * - 传入 unbindDevice 才显示设备表中的「解绑此设备」；传入 rebindCard 才显示「换绑」；
 * - fetchCard 用于操作后按卡号重新获取卡密以刷新详情；
 * - 传入 loadLogs 才显示「操作记录」标签页（首次打开该页时加载，卡密数据变化后重新加载）。
 */
const props = defineProps<{
  appName?: (appId: string) => string
  unbindDevice?: (body: UnbindDeviceInput) => Promise<UnbindDeviceResult>
  fetchCard?: (cardKey: string) => Promise<Card | null>
  /** 换绑 */
  rebindCard?: (body: RebindCardInput) => Promise<RebindCardResult>
  /** 某张卡的操作记录（分页） */
  loadLogs?: (cardKey: string, q: PageQuery) => Promise<Paged<LogEntry>>
  /** 卡密数据。传了 loadData 才显示「卡密数据」标签页；saveData / removeData 不传则只读 */
  loadData?: (cardKey: string) => Promise<CardDataItem[]>
  saveData?: (cardKey: string, body: CardDataInput) => Promise<CardDataItem>
  removeData?: (cardKey: string, key: string) => Promise<unknown>
}>()

const visible = defineModel<boolean>({ required: true })
const card = defineModel<Card | null>('card', { required: true })

const emit = defineEmits<{
  /** 卡密数据已变更（父组件应刷新列表） */
  changed: []
}>()

defineSlots<{ footer?: (props: { card: Card }) => unknown }>()

/** 当前标签页（三个标签页的逻辑都要用，放在最前面） */
const tab = ref<'detail' | 'logs' | 'data'>('detail')

// ---------------------------------------------------------------- 卡密数据

const DataCol = ElTableColumn<CardDataItem>
const dataItems = ref<CardDataItem[]>([])
const dataLoading = ref(false)
/** 已加载数据对应的卡号；null = 需要（重新）加载 */
const dataFor = ref<string | null>(null)
const dataForm = reactive<{ key: string; value: string; locked: boolean }>({ key: '', value: '', locked: true })
/** 正在改已有的一项（键不可改） */
const dataEditing = ref(false)
const dataSaving = ref(false)
let dataSeq = 0

async function loadDataItems(): Promise<void> {
  const c = card.value
  if (!c || !props.loadData) return
  const seq = ++dataSeq
  const key = c.card_key
  dataLoading.value = true
  try {
    const rows = await props.loadData(key)
    if (seq !== dataSeq) return
    dataItems.value = rows
    dataFor.value = key
  } catch {
    /* http 层已提示 */
  } finally {
    if (seq === dataSeq) dataLoading.value = false
  }
}

function editDataItem(row?: CardDataItem): void {
  dataEditing.value = !!row
  Object.assign(
    dataForm,
    row ? { key: row.key, value: row.value, locked: row.locked } : { key: '', value: '', locked: true },
  )
}

async function saveDataItem(): Promise<void> {
  const c = card.value
  if (!c || !props.saveData) return
  const key = dataForm.key.trim()
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(key)) {
    ElMessage.warning('键为字母、数字、下划线、点、横线，最长 64')
    return
  }
  dataSaving.value = true
  try {
    await props.saveData(c.card_key, { key, value: dataForm.value, locked: dataForm.locked })
    ElMessage.success('已保存')
    editDataItem()
    await loadDataItems()
  } catch {
    /* http 层已提示 */
  } finally {
    dataSaving.value = false
  }
}

async function removeDataItem(row: CardDataItem): Promise<void> {
  const c = card.value
  if (!c || !props.removeData) return
  if (!(await confirmAction(`删除这张卡的数据「${row.key}」？`, { danger: true }))) return
  try {
    await props.removeData(c.card_key, row.key)
    ElMessage.success('已删除')
    if (dataEditing.value && dataForm.key === row.key) editDataItem()
    await loadDataItems()
  } catch {
    /* http 层已提示 */
  }
}

// 首次切到「卡密数据」时加载；换了卡或重新打开弹窗时作废旧数据
watch(tab, (t) => {
  if (t === 'data' && dataFor.value === null) loadDataItems()
})
watch([visible, () => card.value?.card_key], () => {
  dataSeq++
  dataItems.value = []
  dataFor.value = null
  dataLoading.value = false
  editDataItem()
  if (visible.value && tab.value === 'data') loadDataItems()
})
// 同一张卡在底部按钮操作后会换成新对象（「重置」会清掉客户端写的数据）：已加载的数据过期，正在看就重载；填了一半的表单不动
watch(card, (c, old) => {
  if (!c || !old || c.card_key !== old.card_key) return // 换卡 / 关闭由上面处理
  dataFor.value = null
  if (visible.value && tab.value === 'data') loadDataItems()
})

// ---------------------------------------------------------------- 操作记录

const LOG_PAGE_SIZE = 20
const logs = ref<LogEntry[]>([])
const logTotal = ref(0)
const logPage = ref(1)
const logLoading = ref(false)
/** 已加载记录对应的卡号；null = 需要（重新）加载 */
const logsFor = ref<string | null>(null)
let logSeq = 0

async function loadLogPage(p: number): Promise<void> {
  const c = card.value
  if (!c || !props.loadLogs) return
  const seq = ++logSeq
  const key = c.card_key
  logPage.value = p
  logLoading.value = true
  try {
    const r = await props.loadLogs(key, { page: p, page_size: LOG_PAGE_SIZE })
    if (seq !== logSeq) return
    logs.value = r.items
    logTotal.value = r.total
    logsFor.value = key
  } catch {
    /* http 层已提示 */
  } finally {
    if (seq === logSeq) logLoading.value = false
  }
}

// 首次切到「操作记录」时加载
watch(tab, (t) => {
  if (t === 'logs' && logsFor.value === null) loadLogPage(1)
})
// 打开弹窗时回到「详情」并清空旧记录
watch(visible, (v) => {
  if (!v) return
  tab.value = 'detail'
  logSeq++
  logs.value = []
  logTotal.value = 0
  logsFor.value = null
  logLoading.value = false
})
// 卡密数据变化（换了卡，或弹窗内 / 底部按钮操作后刷新）→ 记录过期；正在看记录时立即重载
watch(card, (c, old) => {
  const sameCard = !!c && !!old && c.card_key === old.card_key
  logsFor.value = null
  if (!c) return
  if (tab.value === 'logs') loadLogPage(sameCard ? logPage.value : 1)
})

/** 先用接口返回值局部更新，再按卡号重新获取完整数据 */
async function refresh(cardKey: string, patch: Partial<Card>): Promise<void> {
  if (card.value?.card_key === cardKey) card.value = { ...card.value, ...patch }
  emit('changed')
  if (!props.fetchCard) return
  try {
    const fresh = await props.fetchCard(cardKey)
    if (fresh && card.value?.card_key === cardKey) card.value = fresh
  } catch {
    /* http 层已提示 */
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="卡密详情" width="840px" append-to-body>
    <template v-if="card">
      <CardDetailHero :card="card" :app-name="appName" />

      <el-tabs v-model="tab" class="detail-tabs">
        <el-tab-pane label="详情" name="detail">
          <CardDetailInfo :card="card" />
          <CardDetailDevices :card="card" :unbind-device="unbindDevice" :rebind-card="rebindCard" :refresh="refresh" />
        </el-tab-pane>

        <el-tab-pane v-if="loadLogs" label="操作记录" name="logs" lazy>
          <CardDetailLogs
            :logs="logs"
            :total="logTotal"
            :page="logPage"
            :page-size="LOG_PAGE_SIZE"
            :loading="logLoading"
            @page-change="loadLogPage"
          />
        </el-tab-pane>

        <el-tab-pane v-if="loadData" label="卡密数据" name="data" lazy>
          <p class="hint data-hint">
            这张卡自己的一组键值。客户端登录后能读，也能写自己的（比如保存用户的设置）。标了「锁定」的只有后台能改，客户端只读——适合「这张卡开没开某个功能」这类不能让客户端自己改的。
          </p>
          <div class="sub-table">
            <el-table
              v-loading="dataLoading"
              :data="dataItems"
              row-key="key"
              size="small"
              empty-text="这张卡还没有数据"
            >
              <DataCol label="键" min-width="140">
                <template #default="{ row }: { row: CardDataItem }"
                  ><span class="mono">{{ row.key }}</span></template
                >
              </DataCol>
              <DataCol label="值" min-width="220" show-overflow-tooltip>
                <template #default="{ row }: { row: CardDataItem }"
                  ><span class="mono">{{ row.value }}</span></template
                >
              </DataCol>
              <DataCol label="权限" width="100">
                <template #default="{ row }: { row: CardDataItem }">
                  <el-tag v-if="row.locked" type="warning" size="small" effect="plain">锁定</el-tag>
                  <span v-else class="muted">客户端可改</span>
                </template>
              </DataCol>
              <DataCol label="更新时间" width="150">
                <template #default="{ row }: { row: CardDataItem }"
                  ><span class="num muted">{{ fmtTime(row.updated_at) }}</span></template
                >
              </DataCol>
              <DataCol v-if="saveData" label="操作" width="110">
                <template #default="{ row }: { row: CardDataItem }">
                  <el-button size="small" link type="primary" @click="editDataItem(row)">编辑</el-button>
                  <el-button v-if="removeData" size="small" link type="danger" @click="removeDataItem(row)"
                    >删除</el-button
                  >
                </template>
              </DataCol>
            </el-table>
          </div>
          <div v-if="saveData" class="form-well data-form">
            <el-input
              v-model="dataForm.key"
              :disabled="dataEditing"
              placeholder="键（字母数字 _ . -）"
              class="mono"
              maxlength="64"
              style="width: 185px"
            />
            <el-input
              v-model="dataForm.value"
              type="textarea"
              :autosize="{ minRows: 1, maxRows: 6 }"
              resize="none"
              placeholder="值"
              class="mono"
              :maxlength="LIMITS.cardData.valueMax"
              style="flex: 1; min-width: 160px"
            />
            <el-checkbox v-model="dataForm.locked" class="lock-check">锁定</el-checkbox>
            <el-button type="primary" size="small" :loading="dataSaving" @click="saveDataItem">{{
              dataEditing ? '保存' : '新增'
            }}</el-button>
            <el-button v-if="dataEditing" size="small" @click="editDataItem()">取消</el-button>
          </div>
        </el-tab-pane>
      </el-tabs>
    </template>

    <template #footer>
      <div class="foot">
        <div class="toolbar">
          <slot v-if="card" name="footer" :card="card" />
        </div>
        <el-button class="foot-close" @click="visible = false">关闭</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped src="./card-detail/sub-table.css"></style>
<style scoped>
.data-hint {
  margin: 0 0 10px;
}
.data-form {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 12px;
  flex-wrap: wrap;
}
.lock-check {
  height: 36px;
}
.data-form .el-button {
  margin-top: 3px;
}
.foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px 12px;
  flex-wrap: wrap;
}
.foot-close {
  margin-left: auto;
}
.detail-tabs :deep(.el-tabs__header) {
  margin-bottom: 12px;
}
</style>
