<script setup lang="ts">
import { LIMITS } from '@limits'
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElTableColumn } from 'element-plus'
import CurrentAppTag from '@/components/CurrentAppTag.vue'
import PageHeader from '@/components/PageHeader.vue'
import FilterBar from '@/components/FilterBar.vue'
import { importCards, listCardTypes } from '@/api/admin'
import { useAppsStore } from '@/stores/apps'
import { useAppScope } from '@/composables/useAppScope'
import type { CardType, ImportCardItem, ImportCardsResult } from '@/types'
import { fmtTime } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'

const router = useRouter()
const appsStore = useAppsStore()

const types = ref<CardType[]>([])
const defaultTypeId = ref<number | null>(null)
const note = ref('')

/** 导入到侧边栏当前应用；切换应用后重新拉卡种，并清掉上一轮的预览 / 结果 */
async function loadTypes(): Promise<void> {
  types.value = []
  defaultTypeId.value = null
  preview.value = null
  result.value = null
  const app = appId.value
  if (!app) return
  try {
    const rows = await listCardTypes(app)
    if (app === appId.value) types.value = rows // 请求途中切了应用就丢弃
  } catch {
    /* http 层已提示 */
  }
}
const { appId, appName } = useAppScope(loadTypes)
/** 最近一次导入结果所属的应用（导入请求途中切了应用时，结果仍按发起时的应用处理） */
const resultApp = ref('')

// ---------------------------------------------------------------- ① 粘贴 → ② 分析 → ③ 列对应 → ④ 导入

const text = ref('')
type Delim = 'auto' | 'tab' | 'comma' | 'space' | 'pipe'
const delim = ref<Delim>('auto')
const DELIMS: { value: Delim; label: string }[] = [
  { value: 'auto', label: '自动识别' },
  { value: 'tab', label: '制表符（从表格粘贴）' },
  { value: 'comma', label: '逗号' },
  { value: 'space', label: '空格' },
  { value: 'pipe', label: '竖线 |' },
]
type Field = 'card_key' | 'activated_at' | 'expire_at' | 'card_type' | 'hwid' | 'note' | 'skip'
const FIELDS: { value: Field; label: string }[] = [
  { value: 'card_key', label: '卡密' },
  { value: 'activated_at', label: '激活 / 注册时间' },
  { value: 'expire_at', label: '到期时间' },
  { value: 'card_type', label: '卡种名' },
  { value: 'hwid', label: '机器码' },
  { value: 'note', label: '备注' },
  { value: 'skip', label: '忽略这列' },
]

const lines = computed(() =>
  text.value
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean),
)
const splitLine = (l: string): string[] => {
  switch (delim.value) {
    case 'tab':
      return l.split('\t')
    case 'comma':
      return l.split(',')
    case 'pipe':
      return l.split('|')
    case 'space':
      return l.split(/\s+/)
    default:
      if (l.includes('\t')) return l.split('\t')
      if (l.includes('|')) return l.split('|')
      if (l.includes(',')) return l.split(',')
      return l.split(/\s+/)
  }
}
const analyzed = ref(false)
const columns = ref<Field[]>([])
const sample = computed(() => lines.value.slice(0, 5).map(splitLine))
const colCount = computed(() => Math.max(0, ...sample.value.map((r) => r.length)))

/** 默认的列顺序：卡密 激活时间 到期时间 卡种名称 机器码 备注 */
function guess(n: number): Field[] {
  const g: Field[] = ['card_key', 'activated_at', 'expire_at', 'card_type', 'hwid', 'note']
  return Array.from({ length: n }, (_, i) => g[i] ?? 'skip')
}
function analyze(): void {
  if (!lines.value.length) {
    ElMessage.warning('先粘贴数据')
    return
  }
  columns.value = guess(colCount.value)
  analyzed.value = true
  preview.value = null
}
watch([text, delim], () => {
  analyzed.value = false
  preview.value = null
})

/** 时间：支持 2024-04-26 12:45:49、2024/4/26、2024-04-26、13 位毫秒、10 位秒；永久 / 空 = 永久 */
function parseTime(s: string): number | null | 'bad' {
  const v = s.trim()
  if (!v || v === '永久' || v === '-' || v.toLowerCase() === 'null') return null
  if (/^\d{13}$/.test(v)) return Number(v)
  if (/^\d{10}$/.test(v)) return Number(v) * 1000
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(v)
  if (!m) return 'bad'
  const [y, mo, d, h, mi, se] = [
    Number(m[1]),
    Number(m[2]),
    Number(m[3]),
    Number(m[4] ?? 0),
    Number(m[5] ?? 0),
    Number(m[6] ?? 0),
  ]
  const dt = new Date(y, mo - 1, d, h, mi, se)
  // JS 会把 13 月 / 32 日往后滚，这里要求各段原样对上
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d || h > 23 || mi > 59 || se > 59)
    return 'bad'
  return dt.getTime()
}
/** 卡号长度与服务端共用一份上限（8–64 位） */
const KEY_RE = new RegExp(`^[A-Z0-9][A-Z0-9_-]{${LIMITS.cards.importKeyMin - 1},${LIMITS.cards.importKeyMax - 1}}$`)

interface Row extends ImportCardItem {
  _line: number
  _error?: string
}
const preview = ref<Row[] | null>(null)
const Col = ElTableColumn<Row>
const SampleCol = ElTableColumn<string[]>
type Skipped = ImportCardsResult['skipped'][number]
const SkipCol = ElTableColumn<Skipped>

function buildRows(): Row[] {
  const keyCol = columns.value.indexOf('card_key')
  return lines.value.map((l, i) => {
    const parts = splitLine(l).map((p) => p.trim())
    const row: Row = { _line: i + 1, card_key: (parts[keyCol] ?? '').toUpperCase() }
    columns.value.forEach((f, ci) => {
      const v = parts[ci] ?? ''
      if (f === 'card_key' || f === 'skip') return
      if (f === 'activated_at' || f === 'expire_at') {
        if (!v) return
        const t = parseTime(v)
        if (t === 'bad') row._error = `${f === 'activated_at' ? '激活' : '到期'}时间「${v}」看不懂`
        else row[f] = t
      } else if (v) row[f] = v
    })
    if (!row.card_key) row._error = '没有卡密'
    else if (!KEY_RE.test(row.card_key)) row._error = '卡号格式不对（8-64 位字母数字 - _）'
    else if (!row.card_type && defaultTypeId.value === null && !row._error) row._error = '没有卡种，也没选默认卡种'
    return row
  })
}
function doPreview(): void {
  if (!columns.value.includes('card_key')) {
    ElMessage.warning('至少要有一列是「卡密」')
    return
  }
  preview.value = buildRows()
}
const previewBad = computed(() => (preview.value ?? []).filter((r) => r._error).length)
const previewActivated = computed(
  () =>
    (preview.value ?? []).filter((r) => !r._error && (r.activated_at !== undefined || r.expire_at !== undefined))
      .length,
)

const importing = ref(false)
const result = ref<ImportCardsResult | null>(null)
async function doImport(): Promise<void> {
  if (!preview.value) return
  if (!appId.value) {
    ElMessage.warning('还没有应用，先到「应用管理」创建一个')
    return
  }
  const rows = preview.value.filter((r) => !r._error)
  if (!rows.length) {
    ElMessage.warning('没有可导入的行')
    return
  }
  if (rows.length > 5000) {
    ElMessage.warning('一次最多 5000 行，请分批')
    return
  }
  const hasTypeCol = columns.value.includes('card_type')
  if (!hasTypeCol && defaultTypeId.value === null) {
    ElMessage.warning('数据里没有卡种列，请选一个默认卡种')
    return
  }
  if (
    !(await confirmAction(
      `导入 ${rows.length} 张卡到「${appsStore.nameOf(appId.value)}」？其中 ${previewActivated.value} 张按已激活导入（带激活 / 到期时间），其余按未使用。`,
    ))
  )
    return
  const app = appId.value
  importing.value = true
  try {
    const r = await importCards({
      app_id: app,
      default_card_type_id: defaultTypeId.value ?? undefined,
      note: note.value.trim() || undefined,
      items: rows.map(({ _line, _error, ...it }) => it),
    })
    ElMessage.success(`导入完成（${appsStore.nameOf(app)}）：成功 ${r.imported} 张，跳过 ${r.skipped.length} 张`)
    // 导入途中切了应用：页面已经换成另一个应用的上下文，结果只提示、不挂到新应用下面
    if (app !== appId.value) return
    result.value = r
    resultApp.value = app
  } catch {
    /* http 层已提示 */
  } finally {
    importing.value = false
  }
}
function viewImported(): void {
  if (result.value)
    router.push({
      path: '/admin/cards',
      query: { app_id: resultApp.value || appId.value, batch_id: result.value.batch_id },
    })
}
function clearAll(): void {
  text.value = ''
  analyzed.value = false
  preview.value = null
  result.value = null
}
</script>

<template>
  <div>
    <PageHeader
      title="导入卡密"
      description="从别的验证系统迁移时，把已经发出去的卡导进来，老用户拿原卡密直接登录。每行一张卡；带激活 / 到期时间的按已激活导入，只有卡密的按未使用导入。卡种按名字匹配本应用的卡种（名字不一致先去卡种管理建好），没有卡种列时用默认卡种；带机器码的行会直接绑定该设备。"
    >
      <template #title-extra><CurrentAppTag /></template>
    </PageHeader>

    <FilterBar>
      <el-form-item label="导入到应用"
        ><span class="fixed-app"
          >{{ appName }} <span class="muted mono">{{ appId }}</span></span
        ></el-form-item
      >
      <el-form-item label="默认卡种">
        <el-select v-model="defaultTypeId" clearable placeholder="数据里没有卡种列时用" style="width: 220px">
          <el-option v-for="t in types" :key="t.id" :label="t.name" :value="t.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="统一备注"
        ><el-input v-model="note" placeholder="如：旧系统迁移" :maxlength="LIMITS.cards.noteMax" style="width: 200px"
      /></el-form-item>
    </FilterBar>

    <el-card shadow="never" class="step">
      <template #header>
        <div class="step-head">
          <div class="step-title"><span class="step-no">1</span>粘贴数据</div>
          <span class="muted small">{{ lines.length }} 行待分析</span>
        </div>
      </template>
      <p class="step-desc muted">
        每行一张卡，列之间用制表符 / 逗号 / 空格 / 竖线分隔。默认按「卡密 激活时间 到期时间 卡种名称」的顺序识别各列。
      </p>
      <el-input
        v-model="text"
        type="textarea"
        :rows="10"
        class="mono"
        placeholder="BCSFA27ZCKX562PEN9LUAJ387L	2026-10-11 15:10:04	2026-10-12 15:10:04	天卡&#10;AB12-CD34-EF56-GH78"
      />
      <div class="toolbar step-bar">
        <span class="muted small">分隔符</span>
        <el-select v-model="delim" style="width: 200px">
          <el-option v-for="d in DELIMS" :key="d.value" :label="d.label" :value="d.value" />
        </el-select>
        <el-button type="primary" :disabled="!lines.length" @click="analyze">分析数据</el-button>
        <el-button @click="clearAll">清空</el-button>
      </div>
    </el-card>

    <el-card v-if="analyzed" shadow="never" class="step">
      <template #header>
        <div class="step-head">
          <div class="step-title"><span class="step-no">2</span>确认每列含义</div>
          <span class="muted small">按第一行切出 {{ colCount }} 列</span>
        </div>
      </template>
      <el-table :data="sample" size="small">
        <SampleCol v-for="i in colCount" :key="i" min-width="160">
          <template #header>
            <el-select v-model="columns[i - 1]" size="small" style="width: 140px">
              <el-option v-for="f in FIELDS" :key="f.value" :label="f.label" :value="f.value" />
            </el-select>
          </template>
          <template #default="{ row }: { row: string[] }"
            ><span class="mono">{{ row[i - 1] ?? '' }}</span></template
          >
        </SampleCol>
      </el-table>
      <div class="toolbar step-bar">
        <el-button type="primary" @click="doPreview">生成预览</el-button>
      </div>
    </el-card>

    <el-card v-if="preview" shadow="never" class="step">
      <template #header>
        <div class="step-head">
          <div class="step-title"><span class="step-no">3</span>预览并导入</div>
          <span class="muted small"
            >共 {{ preview.length }} 行 · 可导入 {{ preview.length - previewBad }} 行（含
            {{ previewActivated }} 已激活）· 跳过 {{ previewBad }} 行</span
          >
        </div>
      </template>
      <el-table :data="preview.slice(0, 200)" size="small" max-height="360">
        <Col prop="_line" label="行" width="60" />
        <Col label="卡密" min-width="200"
          ><template #default="{ row }: { row: Row }"
            ><span class="mono">{{ row.card_key }}</span></template
          ></Col
        >
        <Col label="卡种" width="110"
          ><template #default="{ row }: { row: Row }">{{
            row.card_type || (defaultTypeId ? types.find((t) => t.id === defaultTypeId)?.name : '-')
          }}</template></Col
        >
        <Col label="激活时间" width="150"
          ><template #default="{ row }: { row: Row }">{{
            row.activated_at === undefined ? '-' : fmtTime(row.activated_at)
          }}</template></Col
        >
        <Col label="到期时间" width="150"
          ><template #default="{ row }: { row: Row }">{{
            row.expire_at === undefined
              ? row.activated_at !== undefined
                ? '按卡种时长'
                : '-'
              : row.expire_at === null
                ? '永久'
                : fmtTime(row.expire_at)
          }}</template></Col
        >
        <Col label="机器码" min-width="140" show-overflow-tooltip
          ><template #default="{ row }: { row: Row }"
            ><span class="mono">{{ row.hwid || '-' }}</span></template
          ></Col
        >
        <Col label="问题" min-width="160"
          ><template #default="{ row }: { row: Row }"
            ><span v-if="row._error" class="money-neg">{{ row._error }}</span></template
          ></Col
        >
      </el-table>
      <div v-if="preview.length > 200" class="muted small" style="margin-top: 8px">
        只显示前 200 行预览，导入时按全部行处理
      </div>
      <div class="toolbar step-bar">
        <el-button type="primary" :loading="importing" :disabled="preview.length - previewBad === 0" @click="doImport"
          >开始导入</el-button
        >
      </div>
    </el-card>

    <el-card v-if="result" shadow="never" class="step">
      <template #header>
        <div class="step-head">
          <div class="step-title"><span class="step-no done">✓</span>导入结果</div>
          <span class="muted small mono">批次 {{ result.batch_id }}</span>
        </div>
      </template>
      <p style="margin-top: 0">
        成功导入 <b>{{ result.imported }}</b> 张（已激活 {{ result.activated }} 张），跳过
        <b>{{ result.skipped.length }}</b> 张。<el-button link type="primary" @click="viewImported"
          >到卡密管理查看这批 →</el-button
        >
      </p>
      <el-table v-if="result.skipped.length" :data="result.skipped" size="small" max-height="300">
        <SkipCol label="行" width="70"
          ><template #default="{ row }: { row: Skipped }">{{
            preview?.filter((r) => !r._error)[row.index]?._line ?? row.index + 1
          }}</template></SkipCol
        >
        <SkipCol prop="card_key" label="卡密" min-width="200" class-name="mono" />
        <SkipCol prop="reason" label="原因" min-width="240" />
      </el-table>
    </el-card>
  </div>
</template>

<style scoped>
.step + .step {
  margin-top: 20px;
}
.step-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.step-title {
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 9px;
}
.step-desc {
  margin: 0 0 12px;
  font-size: 13px;
}
.step-bar {
  margin-top: 14px;
}
.step-no {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 23px;
  height: 23px;
  border-radius: 7px;
  background: var(--el-color-primary);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
}
.step-no.done {
  background: var(--el-color-success);
}
</style>
