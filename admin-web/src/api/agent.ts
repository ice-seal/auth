import { createHttp } from './http'
import { useAuthStore } from '@/stores/auth'
import type {
  Agent,
  AgentAppOption,
  AgentCardBatchInput,
  AgentCardExportQuery,
  AgentCardQuery,
  AgentDashboardStats,
  AgentNoticeView,
  AgentLogQuery,
  AgentLoginResult,
  AgentPerm,
  AgentPermInput,
  AgentTreeNode,
  AgentUpdateInput,
  BalanceAdjustInput,
  CaptchaAnswer,
  CaptchaInfo,
  BalanceLog,
  BatchResult,
  CardPage,
  KickSessionsResult,
  ListSort,
  LogEntry,
  MakeCardsInput,
  MakeCardsResult,
  OnlineSession,
  PageQuery,
  Paged,
  PasswordChangeInput,
  RebindCardInput,
  RebindCardResult,
  RecycleCardsResult,
  SessionQuery,
  SubAgentCreateInput,
  TransferResult,
  UnbindDeviceInput,
  UnbindDeviceResult,
} from '@/types'

const http = createHttp({
  baseURL: '/agent/api',
  getToken: () => useAuthStore().agent.token,
  /** 2004 = 代理已冻结 / 已过期 / 已删除：与 401 一样强制退出 */
  unauthorizedCodes: [2004],
  onUnauthorized: () => {
    useAuthStore().clearAgent()
    const current = window.location.hash.replace(/^#/, '')
    const redirect = current && !current.startsWith('/agent/login') ? `?redirect=${encodeURIComponent(current)}` : ''
    window.location.hash = `#/agent/login${redirect}`
  },
})

// ---------------------------------------------------------------- 认证

/** captcha 在接口要求验证码时传入 */
export const login = (username: string, password: string, captcha?: CaptchaAnswer | null) =>
  http.post<AgentLoginResult>(
    '/login',
    { username, password, captcha_id: captcha?.id, captcha_code: captcha?.code },
    { skipAuthRedirect: true },
  )
export const getCaptcha = () => http.get<CaptchaInfo>('/captcha', undefined, { silent: true })
export const getMe = () => http.get<Agent>('/me')
/** 改密后旧 token 全部失效，接口返回新 token，调用方应立即换用 */
export const changePassword = (body: PasswordChangeInput) => http.post<{ token: string }>('/password', body)

// ---------------------------------------------------------------- 统计 / 应用

// 带上浏览器的时区，「今天」和逐小时图按看的人的时间算
export const getStats = () => http.get<AgentDashboardStats>('/stats', { tz_offset: new Date().getTimezoneOffset() })
/** 代理端公告（当前有效） */
export const getNotices = () => http.get<AgentNoticeView[]>('/notices')
export const listMyApps = () => http.get<AgentAppOption[]>('/apps')

// ---------------------------------------------------------------- 卡密

export const makeCards = (body: MakeCardsInput) => http.post<MakeCardsResult>('/cards/make', body)
/** 响应带 activated（当前筛选下已激活数） */
export const listCards = (q: AgentCardQuery) => http.get<CardPage>('/cards', q)
export const batchCards = (body: AgentCardBatchInput) => http.post<BatchResult>('/cards/batch', body)
export const unbindCardDevice = (body: UnbindDeviceInput) => http.post<UnbindDeviceResult>('/cards/unbind-device', body)
/** 换绑自己 / 下级的卡 */
export const rebindCard = (body: RebindCardInput) => http.post<RebindCardResult>('/cards/rebind', body)
/** 与列表相同的筛选参数（不分页），text/plain 下载（不必带 batch_id） */
export const exportCards = (q: AgentCardExportQuery, filename = 'cards.txt') =>
  http.download('/cards/export', q, filename)
/** 某张卡的操作记录（自己 / 下级的卡；平台操作显示为 admin「平台」） */
export const getCardLogs = (key: string, q: PageQuery) =>
  http.get<Paged<LogEntry>>(`/cards/${encodeURIComponent(key)}/logs`, q)
export const exportBatch = (batchId: string) => exportCards({ batch_id: batchId }, `cards_${batchId}.txt`)

// ---------------------------------------------------------------- 在线用户（需要 online 能力）

/** q 匹配卡号 / 机器码 / IP */
export const listSessions = (q: SessionQuery = {}) => http.get<OnlineSession[]>('/sessions', q)
export const kickSession = (id: string) => http.post<null>(`/sessions/${encodeURIComponent(id)}/kick`)
/** 批量踢下线 */
export const kickSessions = (ids: string[]) => http.post<KickSessionsResult>('/sessions/kick', { ids })

// ---------------------------------------------------------------- 余额流水 / 日志

export const listBalanceLogs = (q: PageQuery) => http.get<Paged<BalanceLog>>('/balance-logs', q)
export const listLogs = (q: AgentLogQuery) => http.get<Paged<LogEntry>>('/logs', q)

// ---------------------------------------------------------------- 下级代理

/** 默认只返回直属下级（可排序）；scope = 'all' 返回全部下级（按 level、id 排序） */
export const listSubAgents = (q: { scope?: 'all'; sort?: ListSort | null } = {}) =>
  http.get<Agent[]>('/agents', { scope: q.scope, sort: q.sort?.prop, order: q.sort?.order })
/** 全部下级的树（不含自己） */
export const getSubAgentTree = () => http.get<AgentTreeNode[]>('/agents/tree')
/** 删除直属下级（软删除；要求已冻结、无下级、余额为 0；管理员冻结的不能删） */
export const deleteSubAgent = (id: number) => http.del<null>(`/agents/${id}`)
export const createSubAgent = (body: SubAgentCreateInput) => http.post<Agent>('/agents', body)
export const updateSubAgent = (id: number, body: AgentUpdateInput) => http.put<Agent>(`/agents/${id}`, body)
export const resetSubPassword = (id: number, password: string) =>
  http.post<null>(`/agents/${id}/password`, { password })
export const transferToSub = (id: number, body: BalanceAdjustInput) =>
  http.post<TransferResult>(`/agents/${id}/transfer`, body)
export const getSubPerms = (id: number) => http.get<AgentPerm[]>(`/agents/${id}/perms`)
export const setSubPerms = (id: number, perms: AgentPermInput[]) => http.put<null>(`/agents/${id}/perms`, perms)
/** 回收直属下级未使用的卡密（删除，不退款；需要 recycle 能力） */
export const recycleSubCards = (id: number) => http.post<RecycleCardsResult>(`/agents/${id}/recycle-cards`)
