import { computed } from 'vue'
import { useAgentMeStore } from '@/stores/agentMe'
import type { AgentCap } from '@/types'
import { AGENT_CAPS } from '@/utils/format'

/**
 * 当前登录代理的能力开关（来自 /agent/api/me 的 caps，由 agentMe store 加载）。
 * 资料尚未加载时视为没有任何能力（相关按钮先隐藏，加载后出现）。
 */
export function useAgentCaps() {
  const meStore = useAgentMeStore()

  const caps = computed<AgentCap[]>(() => {
    const me = meStore.me
    if (!me) return []
    return AGENT_CAPS.filter((c) => me.caps.includes(c))
  })
  const capSet = computed(() => new Set<AgentCap>(caps.value))
  const loaded = computed(() => meStore.me !== null)

  const has = (cap: AgentCap): boolean => capSet.value.has(cap)

  return { caps, has, loaded }
}
