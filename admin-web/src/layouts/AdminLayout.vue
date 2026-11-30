<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Box } from '@element-plus/icons-vue'
import LayoutShell from '@/components/LayoutShell.vue'
import { adminChildren, visibleMenus } from '@/router/routes'
import { useAuthStore } from '@/stores/auth'
import { useAppsStore } from '@/stores/apps'
import { useCurrentApp } from '@/composables/useCurrentApp'
import { getMe } from '@/api/admin'
import { ROLE_LABEL } from '@/utils/format'

const auth = useAuthStore()
const appsStore = useAppsStore()
const router = useRouter()
const route = useRoute()
const { current: currentApp, set: setCurrentApp } = useCurrentApp()

const menus = computed(() => visibleMenus(adminChildren, auth.admin.role))
const roleTag = computed(() => (auth.admin.role ? ROLE_LABEL[auth.admin.role] : null))

onMounted(async () => {
  appsStore.load().catch(() => undefined)
  try {
    const me = await getMe()
    auth.setAdmin({ token: auth.admin.token, username: me.username, role: me.role })
    const roles = route.meta.roles
    if (roles && !roles.includes(me.role)) {
      ElMessage.warning('当前账号无权访问该页面')
      router.replace('/admin/dashboard')
    }
  } catch {
    /* 401 由 http 层处理 */
  }
})

const appOptions = computed(() => appsStore.apps)
const selectedApp = computed(() =>
  appOptions.value.some((a) => a.app_id === currentApp.value) ? currentApp.value : '',
)
const activeApp = computed(() => appOptions.value.find((a) => a.app_id === selectedApp.value) ?? null)

watch(
  [() => appsStore.apps, () => appsStore.loaded, currentApp],
  ([apps, loaded, cur]) => {
    if (!loaded) return
    if (!apps.some((a) => a.app_id === cur)) setCurrentApp(apps[0]?.app_id ?? '')
  },
  { immediate: true },
)

async function logout(): Promise<void> {
  try {
    await ElMessageBox.confirm('确定退出登录？', '提示', { type: 'warning' })
  } catch {
    return
  }
  auth.clearAdmin()
  appsStore.reset()
  router.replace('/login')
}
</script>

<template>
  <LayoutShell
    brand="AuthSys 管理后台"
    brand-short="管理后台"
    base-path="/admin"
    accent="admin"
    :menus="menus"
    :username="auth.admin.username"
    :tag-label="roleTag?.label"
    :tag-type="roleTag?.type"
    @logout="logout"
  >
    <template #sidebar-extra>
      <div class="app-card">
        <div class="app-card-label">当前应用</div>
        <el-select
          :model-value="selectedApp"
          placeholder="选择应用"
          size="default"
          :loading="appsStore.loading"
          filterable
          class="app-switch"
          @update:model-value="(v: string | null) => setCurrentApp(v ?? '')"
        >
          <template #prefix
            ><el-icon class="app-prefix"><Box /></el-icon
          ></template>
          <el-option v-for="a in appOptions" :key="a.app_id" :label="a.name" :value="a.app_id">
            <span>{{ a.name }}</span>
            <span class="muted mono opt-id">{{ a.app_id }}</span>
          </el-option>
          <template #empty>
            <div class="muted" style="padding: 10px 12px; font-size: 12px">还没有应用，先到「应用管理」创建</div>
          </template>
        </el-select>
        <div v-if="activeApp" class="app-card-id mono">{{ activeApp.app_id }}</div>
      </div>
    </template>
  </LayoutShell>
</template>

<style scoped>
.app-card {
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border);
  border-radius: 10px;
  padding: 9px 10px;
}
.app-card-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--el-text-color-secondary);
  margin-bottom: 6px;
}
.app-switch {
  width: 100%;
}
.app-switch :deep(.el-select__wrapper) {
  background: var(--as-bg-card);
  box-shadow: 0 0 0 1px var(--as-border) inset;
  min-height: 32px;
  padding: 2px 10px;
}
.app-switch :deep(.el-select__selected-item) {
  font-weight: 600;
  font-size: 13px;
}
.app-prefix {
  color: var(--el-color-primary);
}
.app-card-id {
  margin-top: 6px;
  padding: 0 2px;
  font-size: 11.5px;
  color: var(--el-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.opt-id {
  float: right;
  margin-left: 12px;
  font-size: 12px;
}
</style>
