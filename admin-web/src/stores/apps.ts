import { defineStore } from 'pinia'
import { ref } from 'vue'
import { listApps } from '@/api/admin'
import type { App } from '@/types'

/** 管理端应用列表缓存（多个页面的应用选择器共用） */
export const useAppsStore = defineStore('apps', () => {
  const apps = ref<App[]>([])
  const loaded = ref(false)
  const loading = ref(false)
  let pending: Promise<App[]> | null = null

  async function load(force = false): Promise<App[]> {
    if (loaded.value && !force) return apps.value
    if (pending) return pending
    loading.value = true
    pending = listApps()
      .then((list) => {
        apps.value = list
        loaded.value = true
        return list
      })
      .finally(() => {
        loading.value = false
        pending = null
      })
    return pending
  }

  function nameOf(appId: string | null | undefined): string {
    if (!appId) return '-'
    return apps.value.find((a) => a.app_id === appId)?.name ?? appId
  }

  function reset(): void {
    apps.value = []
    loaded.value = false
  }

  return { apps, loaded, loading, load, nameOf, reset }
})
