import { defineStore } from 'pinia'
import { reactive, watch } from 'vue'
import type { AdminRole } from '@/types'

export interface AdminSession {
  token: string
  username: string
  role: AdminRole | ''
}

export interface AgentSession {
  token: string
  username: string
  nickname: string
}

const ADMIN_KEY = 'authsys_admin_session'
const AGENT_KEY = 'authsys_agent_session'

function load<T extends object>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') return { ...fallback, ...(parsed as Partial<T>) }
  } catch {
    /* 损坏的数据直接丢弃 */
  }
  return fallback
}

function save(key: string, value: { token: string }): void {
  try {
    if (value.token) localStorage.setItem(key, JSON.stringify(value))
    else localStorage.removeItem(key)
  } catch {
    /* 隐私模式等情况下忽略 */
  }
}

const emptyAdmin = (): AdminSession => ({ token: '', username: '', role: '' })
const emptyAgent = (): AgentSession => ({ token: '', username: '', nickname: '' })

/** 管理员与代理是两套独立会话，分别持久化 */
export const useAuthStore = defineStore('auth', () => {
  const admin = reactive<AdminSession>(load(ADMIN_KEY, emptyAdmin()))
  const agent = reactive<AgentSession>(load(AGENT_KEY, emptyAgent()))

  watch(admin, (v) => save(ADMIN_KEY, v), { deep: true })
  watch(agent, (v) => save(AGENT_KEY, v), { deep: true })

  function setAdmin(s: AdminSession): void {
    Object.assign(admin, s)
  }
  function clearAdmin(): void {
    Object.assign(admin, emptyAdmin())
  }
  function setAgent(s: AgentSession): void {
    Object.assign(agent, s)
  }
  function clearAgent(): void {
    Object.assign(agent, emptyAgent())
  }
  /** 当前管理员角色是否在列表内 */
  function hasRole(roles: readonly AdminRole[]): boolean {
    return admin.role !== '' && roles.includes(admin.role)
  }

  return { admin, agent, setAdmin, clearAdmin, setAgent, clearAgent, hasRole }
})
