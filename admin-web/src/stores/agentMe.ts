import { defineStore } from 'pinia'
import { ref } from 'vue'
import { getMe } from '@/api/agent'
import type { Agent } from '@/types'

/** 当前登录代理的资料（余额、下级数量等），多个页面共用 */
export const useAgentMeStore = defineStore('agentMe', () => {
  const me = ref<Agent | null>(null)
  const loading = ref(false)

  async function refresh(): Promise<Agent | null> {
    loading.value = true
    try {
      me.value = await getMe()
    } catch {
      /* 错误已由 http 层提示 */
    } finally {
      loading.value = false
    }
    return me.value
  }

  async function ensure(): Promise<Agent | null> {
    return me.value ?? refresh()
  }

  function setBalance(balance: number): void {
    if (me.value) me.value.balance = balance
  }

  function reset(): void {
    me.value = null
  }

  return { me, loading, refresh, ensure, setBalance, reset }
})
