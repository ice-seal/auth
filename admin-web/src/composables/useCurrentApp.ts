import { ref, watch } from 'vue'

const KEY = 'authsys_current_app'

function read(): string {
  try {
    return localStorage.getItem(KEY) ?? ''
  } catch {
    return ''
  }
}

const current = ref<string>(read())
watch(current, (v) => {
  try {
    if (v) localStorage.setItem(KEY, v)
    else localStorage.removeItem(KEY)
  } catch {
    /* 隐私模式 */
  }
})

/**
 * 管理端「当前应用」上下文（侧边栏选择器）。
 * 这是管理端唯一的应用切换入口：卡种 / 变量 / 云函数 / 资源 / 公告 / 导入卡密，以及卡密 / 在线用户 / 留言 / 黑名单 / 日志
 * 都通过 useAppScope 跟随它（黑名单与日志另有范围切换，可以看全局 / 无应用的记录）；概览页是各应用汇总，不受影响。
 * 值的有效性（应用被删、本地残留）由 AdminLayout 在应用列表加载后纠正。
 */
export function useCurrentApp() {
  const set = (appId: string): void => {
    current.value = appId
  }
  return { current, set }
}
