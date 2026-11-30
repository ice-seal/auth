import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useAuthStore } from '@/stores/auth'
import AdminLayout from '@/layouts/AdminLayout.vue'
import AgentLayout from '@/layouts/AgentLayout.vue'
import { adminChildren, agentChildren } from './routes'
import { getInstallStatus } from '@/api/install'

export { adminChildren, agentChildren, visibleMenus } from './routes'

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/admin/dashboard' },
  {
    path: '/install',
    name: 'install',
    component: () => import('@/views/Install.vue'),
    meta: { public: true, title: '安装向导' },
  },
  {
    path: '/login',
    name: 'admin-login',
    component: () => import('@/views/LoginAdmin.vue'),
    meta: { public: true, title: '管理员登录' },
  },
  {
    path: '/agent/login',
    name: 'agent-login',
    component: () => import('@/views/LoginAgent.vue'),
    meta: { public: true, title: '代理登录' },
  },
  {
    path: '/admin',
    component: AdminLayout,
    redirect: '/admin/dashboard',
    meta: { scope: 'admin' },
    children: adminChildren,
  },
  {
    path: '/agent',
    component: AgentLayout,
    redirect: '/agent/dashboard',
    meta: { scope: 'agent' },
    children: agentChildren,
  },
  { path: '/:pathMatch(.*)*', redirect: '/admin/dashboard' },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
})

/**
 * 还没安装（服务端库里没有管理员）时所有页面都转到安装向导；装好以后安装页转到登录页。
 * 状态只在打开页面后第一次跳转时查一次；查不到（网络错误）就当已安装。
 */
let installed: boolean | null = null
export function markInstalled(): void {
  installed = true
}

router.beforeEach(async (to) => {
  if (installed === null) {
    try {
      installed = (await getInstallStatus()).installed
    } catch {
      installed = true
    }
  }
  if (!installed && to.name !== 'install') return { name: 'install' }
  if (installed && to.name === 'install') return { path: '/login' }
  if (to.meta.public) return true
  const auth = useAuthStore()
  if (to.meta.scope === 'agent') {
    if (!auth.agent.token) return { path: '/agent/login', query: { redirect: to.fullPath } }
    return true
  }
  if (!auth.admin.token) return { path: '/login', query: { redirect: to.fullPath } }
  const roles = to.meta.roles
  if (roles && !auth.hasRole(roles)) {
    ElMessage.warning('当前账号无权访问该页面')
    return { path: '/admin/dashboard' }
  }
  return true
})

router.afterEach((to) => {
  const base = to.meta.scope === 'agent' ? 'AuthSys 代理后台' : 'AuthSys 管理后台'
  document.title = to.meta.title ? `${to.meta.title} - ${base}` : base
})

export default router
