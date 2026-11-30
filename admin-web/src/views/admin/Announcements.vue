<script setup lang="ts">
import { LIMITS } from '@limits'
import { computed, reactive, ref } from 'vue'
import { ElMessage, ElTableColumn, type FormInstance, type FormRules } from 'element-plus'
import { Plus, Refresh } from '@element-plus/icons-vue'
import CurrentAppTag from '@/components/CurrentAppTag.vue'
import PageHeader from '@/components/PageHeader.vue'
import NumberInput from '@/components/NumberInput.vue'
import { createAnnouncement, deleteAnnouncement, listAnnouncements, updateAnnouncement } from '@/api/admin'
import { useAppsStore } from '@/stores/apps'
import { useAuthStore } from '@/stores/auth'
import { useAppScope } from '@/composables/useAppScope'
import { WRITE_ROLES } from '@/directives/role'
import type { Announcement, AnnouncementInput, AnnouncementType } from '@/types'
import { ANNOUNCEMENT_TYPE, fmtTime } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'

const appsStore = useAppsStore()
const auth = useAuthStore()
const canWrite = computed(() => auth.hasRole(WRITE_ROLES))
const Col = ElTableColumn<Announcement>

const list = ref<Announcement[]>([])
const loading = ref(false)

async function load(): Promise<void> {
  const app = appId.value
  if (!app) {
    list.value = []
    return
  }
  loading.value = true
  try {
    const rows = await listAnnouncements(app)
    if (app !== appId.value) return // 请求途中切了应用：丢弃旧应用的结果，免得把 A 的数据显示在 B 下
    list.value = rows
  } catch {
    if (app === appId.value) list.value = []
  } finally {
    if (app === appId.value) loading.value = false
  }
}
const { appId } = useAppScope(load)

/** 当前是否在展示期内 */
function liveState(a: Announcement): { label: string; type: 'success' | 'info' | 'warning' } {
  if (!a.enabled) return { label: '已停用', type: 'info' }
  const now = Date.now()
  if (a.start_at !== null && now < a.start_at) return { label: '未开始', type: 'warning' }
  if (a.end_at !== null && now > a.end_at) return { label: '已结束', type: 'info' }
  return { label: '展示中', type: 'success' }
}

const TYPE_OPTIONS: { value: AnnouncementType; label: string }[] = [
  { value: 'info', label: '普通（info）' },
  { value: 'warning', label: '警告（warning）' },
  { value: 'popup', label: '弹窗（popup）' },
]

// ---------------------------------------------------------------- 表单

type FormState = Omit<AnnouncementInput, 'app_id' | 'start_at' | 'end_at'> & {
  start_at: number | null
  end_at: number | null
}
const blank = (): FormState => ({
  title: '',
  content: '',
  type: 'info',
  enabled: true,
  sort: 0,
  start_at: null,
  end_at: null,
})

const dialog = ref(false)
const editing = ref<Announcement | null>(null)
const saving = ref(false)
const formRef = ref<FormInstance>()
const form = reactive<FormState>(blank())
const rules: FormRules = {
  title: [
    { required: true, message: '请输入标题', trigger: 'blur' },
    { max: 100, message: '最多 100 个字符', trigger: 'blur' },
  ],
  content: [{ required: true, message: '请输入内容', trigger: 'blur' }],
  end_at: [
    {
      validator: (_r, v: number | null, cb) =>
        v !== null && form.start_at !== null && Number(v) <= Number(form.start_at)
          ? cb(new Error('结束时间必须晚于开始时间'))
          : cb(),
      trigger: 'change',
    },
  ],
}

function openForm(a?: Announcement): void {
  editing.value = a ?? null
  Object.assign(
    form,
    a
      ? {
          title: a.title,
          content: a.content,
          type: a.type,
          enabled: a.enabled,
          sort: a.sort,
          start_at: a.start_at,
          end_at: a.end_at,
        }
      : blank(),
  )
  dialog.value = true
  formRef.value?.clearValidate()
}

async function save(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  saving.value = true
  const body: AnnouncementInput = {
    app_id: editing.value?.app_id ?? appId.value,
    title: form.title.trim(),
    content: form.content,
    type: form.type,
    enabled: form.enabled,
    sort: form.sort,
    start_at: form.start_at === null ? null : Number(form.start_at),
    end_at: form.end_at === null ? null : Number(form.end_at),
  }
  try {
    if (editing.value) await updateAnnouncement(editing.value.id, body)
    else await createAnnouncement(body)
    ElMessage.success('已保存')
    dialog.value = false
    load()
  } catch {
    /* http 层已提示 */
  } finally {
    saving.value = false
  }
}

async function remove(a: Announcement): Promise<void> {
  if (!(await confirmAction(`删除公告「${a.title}」？`, { danger: true }))) return
  try {
    await deleteAnnouncement(a.id)
    ElMessage.success('已删除')
    load()
  } catch {
    /* http 层已提示 */
  }
}

async function toggleEnabled(a: Announcement, enabled: boolean): Promise<void> {
  try {
    await updateAnnouncement(a.id, {
      app_id: a.app_id,
      title: a.title,
      content: a.content,
      type: a.type,
      enabled,
      sort: a.sort,
      start_at: a.start_at,
      end_at: a.end_at,
    })
    a.enabled = enabled
    ElMessage.success(enabled ? '已启用' : '已停用')
  } catch {
    /* http 层已提示 */
  }
}
</script>

<template>
  <div>
    <PageHeader
      title="公告"
      description="客户端登录时会收到当前有效（已启用且在生效时间范围内）的公告列表；「弹窗」类型由 SDK 以弹窗形式展示。"
    >
      <template #title-extra><CurrentAppTag /></template>
      <template #actions>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        <el-button v-role="WRITE_ROLES" type="primary" :icon="Plus" :disabled="!appId" @click="openForm()"
          >新建公告</el-button
        >
      </template>
    </PageHeader>

    <el-empty v-if="!appId && !appsStore.loading" description="还没有应用，先到「应用管理」创建一个" />
    <el-table v-else v-loading="loading" :data="list" empty-text="该应用还没有公告">
      <Col label="标题" min-width="180" show-overflow-tooltip>
        <template #default="{ row }: { row: Announcement }"
          ><span class="title">{{ row.title }}</span></template
        >
      </Col>
      <Col label="类型" width="90" align="center">
        <template #default="{ row }: { row: Announcement }">
          <el-tag :type="ANNOUNCEMENT_TYPE[row.type]?.type ?? 'info'" size="small">{{
            ANNOUNCEMENT_TYPE[row.type]?.label ?? row.type
          }}</el-tag>
        </template>
      </Col>
      <Col label="内容" min-width="240" show-overflow-tooltip>
        <template #default="{ row }: { row: Announcement }"
          ><span class="muted">{{ row.content }}</span></template
        >
      </Col>
      <Col label="状态" width="90" align="center">
        <template #default="{ row }: { row: Announcement }">
          <el-tag :type="liveState(row).type" size="small" effect="plain">{{ liveState(row).label }}</el-tag>
        </template>
      </Col>
      <Col label="启用" width="76" align="center">
        <template #default="{ row }: { row: Announcement }">
          <el-switch
            :model-value="row.enabled"
            :disabled="!canWrite"
            size="small"
            @update:model-value="(v) => toggleEnabled(row, v === true)"
          />
        </template>
      </Col>
      <Col prop="sort" label="排序" width="64" align="center" />
      <Col label="生效时间" min-width="220">
        <template #default="{ row }: { row: Announcement }">
          <span v-if="row.start_at === null && row.end_at === null" class="muted">不限</span>
          <span v-else class="num"
            >{{ row.start_at === null ? '不限' : fmtTime(row.start_at) }} ~
            {{ row.end_at === null ? '不限' : fmtTime(row.end_at) }}</span
          >
        </template>
      </Col>
      <Col v-if="canWrite" label="操作" width="120" fixed="right">
        <template #default="{ row }: { row: Announcement }">
          <el-button size="small" link type="primary" @click="openForm(row)">编辑</el-button>
          <el-button size="small" link type="danger" @click="remove(row)">删除</el-button>
        </template>
      </Col>
    </el-table>

    <el-dialog v-model="dialog" :title="editing ? '编辑公告' : '新建公告'" width="620px" :close-on-click-modal="false">
      <div class="dialog-ctx">
        <span class="dialog-ctx-label">所属应用</span>
        <span class="fixed-app">{{ appsStore.nameOf(editing?.app_id ?? appId) }}</span>
      </div>
      <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
        <div class="form-grid">
          <el-form-item label="公告标题" prop="title" class="span-2">
            <el-input v-model="form.title" placeholder="简明扼要的公告标题" />
          </el-form-item>
          <el-form-item label="公告内容" prop="content" class="span-2">
            <el-input
              v-model="form.content"
              type="textarea"
              :rows="5"
              :maxlength="LIMITS.notice.contentMax"
              show-word-limit
              placeholder="客户端登录后显示的公告正文"
            />
          </el-form-item>
          <el-form-item label="展示类型" prop="type">
            <el-radio-group :model-value="form.type" @update:model-value="(v) => (form.type = v as AnnouncementType)">
              <el-radio-button v-for="t in TYPE_OPTIONS" :key="t.value" :value="t.value">{{ t.label }}</el-radio-button>
            </el-radio-group>
          </el-form-item>
          <el-form-item label="排序权重（越小越靠前）" prop="sort">
            <NumberInput v-model="form.sort" :min="-LIMITS.sortAbsMax" :max="LIMITS.sortAbsMax" width="100%" />
          </el-form-item>
          <el-form-item label="开始时间（留空立即生效）" prop="start_at">
            <el-date-picker
              v-model="form.start_at"
              type="datetime"
              value-format="x"
              placeholder="不填 = 立即生效"
              clearable
            />
          </el-form-item>
          <el-form-item label="结束时间（留空长期有效）" prop="end_at">
            <el-date-picker
              v-model="form.end_at"
              type="datetime"
              value-format="x"
              placeholder="不填 = 一直有效"
              clearable
            />
          </el-form-item>
          <el-form-item prop="enabled" class="span-2">
            <div class="toggle-tile">
              <div class="toggle-tile-meta">
                <span class="toggle-tile-title">立即启用公告</span>
                <span class="toggle-tile-desc">仅已启用且在时间范围内的公告会下发给客户端</span>
              </div>
              <el-switch :model-value="form.enabled" @update:model-value="(v) => (form.enabled = v === true)" />
            </div>
          </el-form-item>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.title {
  font-weight: 600;
}
</style>
