<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElTableColumn, type FormInstance, type FormRules } from 'element-plus'
import { Plus, Refresh } from '@element-plus/icons-vue'
import PageHeader from '@/components/PageHeader.vue'
import { createAdmin, deleteAdmin, listAdmins, updateAdmin } from '@/api/admin'
import { useAuthStore } from '@/stores/auth'
import type { AdminRole, AdminUser } from '@/types'
import { ROLE_LABEL, fmtTime } from '@/utils/format'
import { confirmAction, promptNewPassword, promptOwnPassword } from '@/utils/dialogs'

const auth = useAuthStore()
const Col = ElTableColumn<AdminUser>
const list = ref<AdminUser[]>([])
const loading = ref(false)

const ROLE_OPTIONS: { value: AdminRole; label: string; desc: string }[] = [
  { value: 'super_admin', label: '超级管理员', desc: '全部权限，含管理员账号管理与云函数代码' },
  { value: 'admin', label: '管理员', desc: '除管理员账号管理、云函数代码外的全部权限' },
  { value: 'viewer', label: '只读', desc: '只读，可对卡密解绑 / 封禁 / 备注' },
]

const isSelf = (u: AdminUser): boolean => u.username === auth.admin.username

async function load(): Promise<void> {
  loading.value = true
  try {
    list.value = await listAdmins()
  } catch {
    list.value = []
  } finally {
    loading.value = false
  }
}
onMounted(load)

// ---------------------------------------------------------------- 新建

const createVisible = ref(false)
const saving = ref(false)
const formRef = ref<FormInstance>()
const form = reactive<{ username: string; password: string; role: AdminRole }>({
  username: '',
  password: '',
  role: 'admin',
})
const rules: FormRules = {
  username: [
    { required: true, message: '请输入用户名', trigger: 'blur' },
    { pattern: /^[A-Za-z0-9_]{3,32}$/, message: '3-32 位字母、数字或下划线', trigger: 'blur' },
  ],
  password: [
    { required: true, message: '请输入密码', trigger: 'blur' },
    { min: 6, max: 64, message: '密码长度 6-64 位', trigger: 'blur' },
  ],
  role: [{ required: true, message: '请选择角色', trigger: 'change' }],
}

function openCreate(): void {
  Object.assign(form, { username: '', password: '', role: 'admin' })
  createVisible.value = true
  formRef.value?.clearValidate()
}

async function submitCreate(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  // 新建超级管理员要再输一次自己的登录密码（服务端校验）
  let current: string | null | undefined
  if (form.role === 'super_admin') {
    current = await promptOwnPassword('新建超级管理员')
    if (current === null) return
  }
  saving.value = true
  try {
    await createAdmin({
      username: form.username.trim(),
      password: form.password,
      role: form.role,
      current_password: current ?? undefined,
    })
    ElMessage.success('已创建')
    createVisible.value = false
    load()
  } catch {
    /* http 层已提示 */
  } finally {
    saving.value = false
  }
}

// ---------------------------------------------------------------- 修改角色

const roleVisible = ref(false)
const roleTarget = ref<AdminUser | null>(null)
const roleValue = ref<AdminRole>('admin')
const roleSaving = ref(false)

function openRole(u: AdminUser): void {
  roleTarget.value = u
  roleValue.value = u.role
  roleVisible.value = true
}

async function submitRole(): Promise<void> {
  if (!roleTarget.value) return
  let current: string | null | undefined
  if (roleValue.value === 'super_admin' && roleTarget.value.role !== 'super_admin') {
    current = await promptOwnPassword(`把「${roleTarget.value.username}」提成超级管理员`)
    if (current === null) return
  }
  roleSaving.value = true
  try {
    await updateAdmin(roleTarget.value.id, { role: roleValue.value, current_password: current ?? undefined })
    ElMessage.success('角色已修改')
    roleVisible.value = false
    load()
  } catch {
    /* http 层已提示 */
  } finally {
    roleSaving.value = false
  }
}

// ---------------------------------------------------------------- 密码 / 删除

async function changePassword(u: AdminUser): Promise<void> {
  const pwd = await promptNewPassword(u.username)
  if (pwd === null) return
  const current = await promptOwnPassword(`给「${u.username}」重设密码`)
  if (current === null) return
  try {
    await updateAdmin(u.id, { password: pwd, current_password: current })
    ElMessage.success('密码已修改')
  } catch {
    /* http 层已提示 */
  }
}

async function remove(u: AdminUser): Promise<void> {
  if (!(await confirmAction(`删除管理员 ${u.username}？`, { danger: true }))) return
  try {
    await deleteAdmin(u.id)
    ElMessage.success('已删除')
    load()
  } catch {
    /* http 层已提示 */
  }
}

const roleDesc = computed(() => ROLE_OPTIONS.find((r) => r.value === roleValue.value)?.desc ?? '')
const formRoleDesc = computed(() => ROLE_OPTIONS.find((r) => r.value === form.role)?.desc ?? '')
</script>

<template>
  <div>
    <PageHeader
      title="管理员"
      description="超级管理员：全部权限；管理员：除管理员账号与云函数代码外的全部权限；只读：只能看，可对卡密解绑 / 封禁 / 备注。"
    >
      <template #actions>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        <el-button type="primary" :icon="Plus" @click="openCreate">新建管理员</el-button>
      </template>
    </PageHeader>

    <section class="data-card">
      <el-table v-loading="loading" :data="list" empty-text="暂无管理员">
        <Col prop="id" label="ID" width="70" align="center" class-name="num" />
        <Col label="用户名" min-width="180">
          <template #default="{ row }: { row: AdminUser }">
            <div class="admin-cell">
              <span class="admin-badge">{{ row.username.slice(0, 1).toUpperCase() }}</span>
              <span class="uname">{{ row.username }}</span>
              <el-tag v-if="isSelf(row)" size="small" type="success" effect="plain" class="ml">当前账号</el-tag>
            </div>
          </template>
        </Col>
        <Col label="角色" width="130">
          <template #default="{ row }: { row: AdminUser }">
            <el-tag :type="ROLE_LABEL[row.role]?.type ?? 'info'" size="small">{{
              ROLE_LABEL[row.role]?.label ?? row.role
            }}</el-tag>
          </template>
        </Col>
        <Col label="创建时间" min-width="160">
          <template #default="{ row }: { row: AdminUser }"
            ><span class="num muted">{{ fmtTime(row.created_at) }}</span></template
          >
        </Col>
        <Col label="最后登录" min-width="160">
          <template #default="{ row }: { row: AdminUser }"
            ><span class="num">{{ fmtTime(row.last_login_at) }}</span></template
          >
        </Col>
        <Col label="操作" width="240" fixed="right">
          <template #default="{ row }: { row: AdminUser }">
            <span v-if="isSelf(row)" class="muted small">请在「系统设置」修改自己的密码</span>
            <template v-else>
              <el-button size="small" link type="primary" @click="openRole(row)">修改角色</el-button>
              <el-button size="small" link type="primary" @click="changePassword(row)">修改密码</el-button>
              <el-button size="small" link type="danger" @click="remove(row)">删除</el-button>
            </template>
          </template>
        </Col>
      </el-table>
    </section>

    <el-dialog v-model="createVisible" title="新建管理员" width="520px" :close-on-click-modal="false">
      <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
        <div class="form-grid">
          <el-form-item label="用户名" prop="username">
            <el-input v-model="form.username" autocomplete="off" placeholder="3-32 位字母/数字/下划线" />
          </el-form-item>
          <el-form-item label="登录密码" prop="password">
            <el-input
              v-model="form.password"
              type="password"
              show-password
              autocomplete="new-password"
              placeholder="6-64 位密码"
            />
          </el-form-item>
          <el-form-item label="角色权限" prop="role" class="span-2">
            <el-radio-group v-model="form.role" class="role-seg">
              <el-radio-button v-for="r in ROLE_OPTIONS" :key="r.value" :value="r.value">{{ r.label }}</el-radio-button>
            </el-radio-group>
            <div class="form-well role-desc">{{ formRoleDesc }}</div>
          </el-form-item>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitCreate">创建</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="roleVisible" title="修改角色" width="460px" :close-on-click-modal="false">
      <div class="dialog-ctx">
        <span class="dialog-ctx-label">目标账号</span>
        <span class="fixed-app">{{ roleTarget?.username ?? '' }}</span>
      </div>
      <el-form label-position="top">
        <el-form-item label="选择新角色">
          <el-radio-group v-model="roleValue" class="role-seg">
            <el-radio-button v-for="r in ROLE_OPTIONS" :key="r.value" :value="r.value">{{ r.label }}</el-radio-button>
          </el-radio-group>
          <div class="form-well role-desc">{{ roleDesc }}</div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="roleVisible = false">取消</el-button>
        <el-button type="primary" :loading="roleSaving" @click="submitRole">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.admin-cell {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.admin-badge {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-family: var(--as-font-display);
  font-size: 12px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.uname {
  font-weight: 600;
}
.ml {
  margin-left: 2px;
}
.role-seg {
  width: 100%;
  display: flex;
}
.role-seg :deep(.el-radio-button) {
  flex: 1;
}
.role-seg :deep(.el-radio-button__inner) {
  width: 100%;
}
.role-desc {
  margin-top: 10px;
  font-size: 12.5px;
  color: var(--el-text-color-regular);
  line-height: 1.55;
}
</style>
