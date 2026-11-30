import { computed, onMounted, watch, type ComputedRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppsStore } from '@/stores/apps'
import { useCurrentApp } from './useCurrentApp'

/**
 * 管理端页面的应用上下文 —— 唯一来源是侧边栏「当前应用」（useCurrentApp）。
 * - 页面没有自己的应用选择器；侧边栏切换应用时自动调用 load() 重新加载；
 * - 从别处带 `?app_id=` 跳进来时，先把侧边栏当前应用切到它，再从地址里去掉这个参数（不保留第二套状态）；
 * - 等应用列表加载完、且当前应用确实在列表里（或一个应用都没有、当前应用为空）才调用 load()：
 *   本地残留的已删应用、手写的不存在的 `?app_id=` 由 AdminLayout 纠正后再加载，不会先拿无效 id 请求一次；
 * - 一个应用都没有时 load() 照常跑一次（appId 为空串），让全局黑名单、无应用的日志等照常显示。
 *
 * load(first)：first 为 true 表示页面首次加载（此时不要清掉从路由带进来的筛选条件），false 表示侧边栏切换了应用。
 * 页面里按应用发请求的地方要自己防「旧应用的响应后到」：记下发起时的 appId，回来时不一致就丢弃。
 */
export function useAppScope(load: (first: boolean) => void | Promise<void>): {
  appId: ComputedRef<string>
  appName: ComputedRef<string>
} {
  const route = useRoute()
  const router = useRouter()
  const appsStore = useAppsStore()
  const { current, set } = useCurrentApp()

  // 外部链接指定的应用（例如导入完成后跳到卡密列表）
  const fromQuery = route.query.app_id
  if (typeof fromQuery === 'string' && fromQuery) {
    if (fromQuery !== current.value) set(fromQuery)
    const { app_id: _omit, ...rest } = route.query
    void _omit
    router.replace({ query: rest })
  }

  const appId = computed(() => current.value)
  const appName = computed(() => appsStore.nameOf(current.value))

  let ran = false
  let lastApp = ''
  function run(): void {
    if (!appsStore.loaded) return
    // 当前值不在应用列表里：AdminLayout 会把它改成第一个应用（或清空），改完再来
    if (current.value && !appsStore.apps.some((a) => a.app_id === current.value)) return
    if (ran && lastApp === current.value) return
    const first = !ran
    ran = true
    lastApp = current.value
    load(first)
  }
  // 首次加载放在 mounted（页面里的 ref 都已初始化），之后跟随侧边栏切换 / 应用列表到位
  onMounted(run)
  watch(current, run)
  watch(() => appsStore.loaded, run)

  return { appId, appName }
}
