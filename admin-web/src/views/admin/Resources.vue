<script setup lang="ts">
import { LIMITS } from '@limits'
import { computed, reactive, ref } from 'vue'
import { ElMessage, ElTableColumn, type FormInstance, type FormRules } from 'element-plus'
import { Plus, Refresh, UploadFilled } from '@element-plus/icons-vue'
import CurrentAppTag from '@/components/CurrentAppTag.vue'
import PageHeader from '@/components/PageHeader.vue'
import { deleteResource, downloadResource, listResources, updateResourceMeta, uploadResource } from '@/api/admin'
import { useAppsStore } from '@/stores/apps'
import { useAuthStore } from '@/stores/auth'
import { useAppScope } from '@/composables/useAppScope'
import { WRITE_ROLES } from '@/directives/role'
import type { AppResource } from '@/types'
import { fmtBytes, fmtTime } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'

const appsStore = useAppsStore()
const auth = useAuthStore()
const canWrite = computed(() => auth.hasRole(WRITE_ROLES))
const Col = ElTableColumn<AppResource>

const list = ref<AppResource[]>([])
const loading = ref(false)

async function load(): Promise<void> {
  const app = appId.value
  if (!app) {
    list.value = []
    return
  }
  loading.value = true
  try {
    const rows = await listResources(app)
    if (app !== appId.value) return // 请求途中切了应用：丢弃旧应用的结果，免得把 A 的数据显示在 B 下
    list.value = rows
  } catch {
    if (app === appId.value) list.value = []
  } finally {
    if (app === appId.value) loading.value = false
  }
}
const { appId } = useAppScope(load)

// ---------------------------------------------------------------- 上传 / 替换

const dialog = ref(false)
const editing = ref<AppResource | null>(null)
const saving = ref(false)
const formRef = ref<FormInstance>()
const fileInput = ref<HTMLInputElement>()
const form = reactive({ name: '', remark: '' })
const file = ref<File | null>(null)
const rules: FormRules = {
  name: [
    { required: true, message: '请输入资源名', trigger: 'blur' },
    {
      pattern: /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/,
      message: '字母 / 数字 / 下划线开头，可含 . -，最长 64',
      trigger: 'blur',
    },
  ],
}

function openForm(r?: AppResource): void {
  editing.value = r ?? null
  Object.assign(form, r ? { name: r.name, remark: r.remark } : { name: '', remark: '' })
  file.value = null
  dialog.value = true
  formRef.value?.clearValidate()
}

function pickFile(f: File | null): void {
  file.value = f
  if (f && !editing.value && !form.name)
    form.name = f.name
      .replace(/[^A-Za-z0-9_.-]/g, '_')
      .replace(/^[.-]+/, '')
      .slice(0, 64)
}
function onFile(e: Event): void {
  const input = e.target as HTMLInputElement
  pickFile(input.files?.[0] ?? null)
}
function onDrop(e: DragEvent): void {
  pickFile(e.dataTransfer?.files?.[0] ?? null)
}

async function save(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  if (!editing.value && !file.value) {
    ElMessage.warning('请选择文件')
    return
  }
  saving.value = true
  try {
    if (file.value) {
      // 替换时用旧名字上传（接口按名字 upsert：用新名字会另建一个资源），内容换完再改名
      await uploadResource(appId.value, editing.value ? editing.value.name : form.name.trim(), file.value, form.remark)
      // 名字和说明再单独存一次：上传接口的说明走查询参数，空串会被当成「没传 = 保留原说明」，清空说明就清不掉
      if (editing.value)
        await updateResourceMeta(appId.value, editing.value.id, { name: form.name.trim(), remark: form.remark })
    } else if (editing.value) {
      await updateResourceMeta(appId.value, editing.value.id, { name: form.name.trim(), remark: form.remark })
    }
    ElMessage.success('已保存')
    dialog.value = false
    load()
  } catch {
    /* http 层已提示 */
  } finally {
    saving.value = false
  }
}

function download(r: AppResource): void {
  downloadResource(appId.value, r.id, r.filename).catch(() => undefined) // 失败时 http 层已提示
}

async function remove(r: AppResource): Promise<void> {
  if (!(await confirmAction(`删除资源 ${r.name}？客户端再取会收到 1026。`, { danger: true }))) return
  try {
    await deleteResource(appId.value, r.id)
    ElMessage.success('已删除')
    load()
  } catch {
    /* http 层已提示 */
  }
}

async function toggle(r: AppResource, enabled: boolean): Promise<void> {
  try {
    await updateResourceMeta(appId.value, r.id, { enabled })
    r.enabled = enabled
    ElMessage.success(enabled ? '已启用' : '已停用')
  } catch {
    /* http 层已提示 */
  }
}
</script>

<template>
  <div>
    <PageHeader title="资源文件">
      <template #description>
        给应用存放
        DLL、图片、配置包等文件，客户端登录后按名字取（<code>downloadResource(名字)</code>），服务端给出大小、MD5 和 5
        分钟有效的下载地址，SDK 下载后按 MD5 校验。 文件内容存在服务器的数据目录里，随备份一起保存；单个上限由
        <code>RESOURCE_MAX_MB</code> 决定（默认 20 MB）。
      </template>
      <template #title-extra><CurrentAppTag /></template>
      <template #actions>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        <el-button v-role="WRITE_ROLES" type="primary" :icon="Plus" :disabled="!appId" @click="openForm()"
          >上传资源</el-button
        >
      </template>
    </PageHeader>

    <el-empty v-if="!appId && !appsStore.loading" description="还没有应用，先到「应用管理」创建一个" />
    <el-table v-else v-loading="loading" :data="list" empty-text="该应用还没有资源文件">
      <Col label="名称" min-width="150">
        <template #default="{ row }: { row: AppResource }"
          ><span class="mono name">{{ row.name }}</span></template
        >
      </Col>
      <Col prop="filename" label="文件名" min-width="150" show-overflow-tooltip />
      <Col label="大小" width="100" align="right">
        <template #default="{ row }: { row: AppResource }"
          ><span class="num">{{ fmtBytes(row.size) }}</span></template
        >
      </Col>
      <Col label="MD5" min-width="240">
        <template #default="{ row }: { row: AppResource }"
          ><span class="mono small muted">{{ row.md5 }}</span></template
        >
      </Col>
      <Col label="启用" width="80" align="center">
        <template #default="{ row }: { row: AppResource }">
          <el-switch
            :model-value="row.enabled"
            :disabled="!canWrite"
            size="small"
            @change="(v: string | number | boolean) => toggle(row, v === true)"
          />
        </template>
      </Col>
      <Col prop="remark" label="说明" min-width="140" show-overflow-tooltip />
      <Col label="更新时间" width="160">
        <template #default="{ row }: { row: AppResource }">{{ fmtTime(row.updated_at) }}</template>
      </Col>
      <Col label="操作" width="160" fixed="right">
        <template #default="{ row }: { row: AppResource }">
          <el-button size="small" link type="primary" @click="download(row)">下载</el-button>
          <template v-if="canWrite">
            <el-button size="small" link type="primary" @click="openForm(row)">替换</el-button>
            <el-button size="small" link type="danger" @click="remove(row)">删除</el-button>
          </template>
        </template>
      </Col>
    </el-table>

    <el-dialog
      v-model="dialog"
      :title="editing ? `替换资源 - ${editing.name}` : '上传资源'"
      width="560px"
      :close-on-click-modal="false"
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
        <el-form-item label="选择文件">
          <div
            class="drop w-full"
            :class="{ has: !!file }"
            @click="fileInput?.click()"
            @dragover.prevent
            @drop.prevent="onDrop"
          >
            <input ref="fileInput" type="file" class="file-input" @change="onFile" />
            <el-icon :size="26" class="drop-icon"><UploadFilled /></el-icon>
            <div v-if="file" class="drop-text">
              <b>{{ file.name }}</b><span class="muted"> · {{ fmtBytes(file.size) }}</span>
            </div>
            <div v-else class="drop-text">点击选择或把文件拖到这里</div>
            <div class="hint">
              {{ editing ? '不选文件则只改名称 / 说明' : '客户端按下面的资源名下载并自动校验 MD5' }}
            </div>
          </div>
        </el-form-item>
        <div class="form-grid">
          <el-form-item label="资源名" prop="name">
            <el-input v-model="form.name" class="mono" placeholder="如 plugin.dll 或 config-v2" />
          </el-form-item>
          <el-form-item label="说明（可选）" prop="remark">
            <el-input v-model="form.remark" :maxlength="LIMITS.remarkMax" placeholder="版本或用途备注" />
          </el-form-item>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">{{ file ? '上传' : '保存' }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.name {
  font-weight: 600;
}
.drop {
  border: 1px dashed var(--as-border-strong);
  border-radius: 10px;
  padding: 18px 16px;
  text-align: center;
  cursor: pointer;
  background: var(--as-bg-subtle);
  transition:
    border-color 0.15s,
    background 0.15s;
}
.drop:hover,
.drop.has {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}
.drop-icon {
  color: var(--el-color-primary);
}
.drop-text {
  margin-top: 6px;
  font-size: 13px;
  word-break: break-all;
}
.file-input {
  display: none;
}
</style>
