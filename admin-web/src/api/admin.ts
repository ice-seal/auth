import { createHttp } from './http'
import { useAuthStore } from '@/stores/auth'
import type {
  AdminCardBatchInput,
  AdminCardQuery,
  AdminCreateInput,
  AdminLoginResult,
  AdminMe,
  AdminStats,
  AdminUpdateInput,
  AdminUser,
  Agent,
  AgentCreateInput,
  AgentPerm,
  AgentPermInput,
  AgentQuery,
  AgentStatsDetail,
  AgentTreeNode,
  AgentUpdateInput,
  Announcement,
  AnnouncementInput,
  App,
  AppFreezeInput,
  AppInput,
  AppUpdateInput,
  AppVar,
  CardDataInput,
  CardDataItem,
  VarsImportInput,
  AppVersion,
  AppCloneInput,
  AppCloneResult,
  AppResource,
  ImportCardsInput,
  ImportCardsResult,
  BulkAddTimeInput,
  BulkAddTimeResult,
  ResourceMetaInput,
  UserMessage,
  MessageQuery,
  MessageStatus,
  SendMessageInput,
  AgentNotice,
  AgentNoticeInput,
  CloudFunction,
  CloudFunctionInput,
  FunctionTestInput,
  FunctionTestResult,
  BalanceAdjustInput,
  BalanceAdjustResult,
  BalanceLog,
  BalanceLogQuery,
  BatchResult,
  BlacklistEntry,
  BlacklistInput,
  BlacklistQuery,
  CaptchaAnswer,
  CaptchaInfo,
  CardExportQuery,
  CardPage,
  CardType,
  CardTypeInput,
  CardTypeUpdateInput,
  GenerateCardsInput,
  GenerateCardsResult,
  KickSessionsResult,
  LogEntry,
  LogQuery,
  OnlineSession,
  Paged,
  PasswordChangeInput,
  RebindCardInput,
  RebindCardResult,
  RecycleCardsResult,
  ServerInfo,
  SignKeyState,
  SessionQuery,
  TrialQuery,
  TrialRecord,
  UnbindDeviceInput,
  UnbindDeviceResult,
  Fingerprint,
  IntegrityMode,
  RiskCard,
} from '@/types'

const http = createHttp({
  baseURL: '/admin/api',
  getToken: () => useAuthStore().admin.token,
  onUnauthorized: () => {
    useAuthStore().clearAdmin()
    const current = window.location.hash.replace(/^#/, '')
    const redirect = current && !current.startsWith('/login') ? `?redirect=${encodeURIComponent(current)}` : ''
    window.location.hash = `#/login${redirect}`
  },
})
const enc = encodeURIComponent

// ---------------------------------------------------------------- 认证与账号

/** captcha 在接口要求验证码时传入（登录失败响应 data.need_captcha = true，或 getCaptcha.required） */
export const login = (username: string, password: string, captcha?: CaptchaAnswer | null) =>
  http.post<AdminLoginResult>(
    '/login',
    { username, password, captcha_id: captcha?.id, captcha_code: captcha?.code },
    { skipAuthRedirect: true },
  )
/** 取一张新验证码（每次调用生成新的，旧的作废） */
export const getCaptcha = () => http.get<CaptchaInfo>('/captcha', undefined, { silent: true })
export const getMe = () => http.get<AdminMe>('/me')
/** 改密后旧 token 全部失效，接口返回新 token，调用方应立即换用 */
export const changePassword = (body: PasswordChangeInput) => http.post<{ token: string }>('/password', body)
export const getServerInfo = () => http.get<ServerInfo>('/server-info')
/** 生成备用签名密钥（仅超级管理员）；当场生效，不用重启 */
export const createStandbySignKey = () => http.post<SignKeyState>('/sign-key/standby')
/** 备用密钥转正（仅超级管理员，要再输一次自己的登录密码）；只内置了旧公钥的客户端从此握手失败 */
export const promoteSignKey = (password: string) =>
  http.post<SignKeyState & { retired: string }>('/sign-key/promote', { password })

export const listAdmins = () => http.get<AdminUser[]>('/admins')
export const createAdmin = (body: AdminCreateInput) => http.post<AdminUser>('/admins', body)
export const updateAdmin = (id: number, body: AdminUpdateInput) => http.put<null>(`/admins/${id}`, body)
export const deleteAdmin = (id: number) => http.del<null>(`/admins/${id}`)

// ---------------------------------------------------------------- 统计

// 带上浏览器的时区，「今天」和逐小时图按看的人的时间算
export const getStats = () => http.get<AdminStats>('/stats', { tz_offset: new Date().getTimezoneOffset() })

// ---------------------------------------------------------------- 应用

export const listApps = () => http.get<App[]>('/apps')
export const createApp = (body: AppInput) => http.post<App>('/apps', body)
export const updateApp = (appId: string, body: AppUpdateInput) => http.put<App>(`/apps/${enc(appId)}`, body)
export const deleteApp = (appId: string) => http.del<null>(`/apps/${enc(appId)}`)
/** 冻结整个应用（所有在线会话下线，已激活计时卡停止计时）；返回暂停计时的卡数与下线的会话数 */
export const freezeApp = (appId: string, note?: string) => {
  const body: AppFreezeInput = note ? { note } : {}
  return http.post<{ cards: number; sessions: number }>(`/apps/${enc(appId)}/freeze`, body)
}
/** 解冻应用（被应用冻结的卡恢复剩余时长；单独冻结的卡保持冻结）；返回恢复计时的卡数 */
export const unfreezeApp = (appId: string) => http.post<{ cards: number }>(`/apps/${enc(appId)}/unfreeze`)
/** 整应用清理绑定 */
export const unbindAllDevices = (appId: string) =>
  http.post<{ cards: number; devices: number }>(`/apps/${enc(appId)}/unbind-all`)

/** 试用记录分页（q 匹配机器码） */
export const listTrials = (appId: string, q: TrialQuery) =>
  http.get<Paged<TrialRecord>>(`/apps/${enc(appId)}/trials`, q)
/** 重置试用：删除该机器码的试用记录，并踢下线其在线的试用会话 */
export const resetTrial = (id: number) => http.del<{ hwid: string; kicked: number }>(`/trials/${id}`)

// ---------------------------------------------------------------- 卡种

export const listCardTypes = (appId: string) => http.get<CardType[]>('/card-types', { app_id: appId })
export const createCardType = (body: CardTypeInput) => http.post<CardType>('/card-types', body)
export const updateCardType = (id: number, body: CardTypeUpdateInput) => http.put<CardType>(`/card-types/${id}`, body)
export const deleteCardType = (id: number) => http.del<null>(`/card-types/${id}`)

// ---------------------------------------------------------------- 卡密

/** 响应带 activated（当前筛选下已激活数） */
// 带着粘贴的卡号（keys，最多 1000 个）时条件放不进地址，改用 POST 把同样的条件放在请求体里
export const listCards = (q: AdminCardQuery) =>
  q.keys ? http.post<CardPage>('/cards/search', q) : http.get<CardPage>('/cards', q)
export const generateCards = (body: GenerateCardsInput) => http.post<GenerateCardsResult>('/cards/generate', body)
export const batchCards = (body: AdminCardBatchInput) => http.post<BatchResult>('/cards/batch', body)
export const importCards = (body: ImportCardsInput) => http.post<ImportCardsResult>('/cards/import', body)
export const bulkAddTime = (body: BulkAddTimeInput) => http.post<BulkAddTimeResult>('/cards/add-time', body)
export const unbindCardDevice = (body: UnbindDeviceInput) => http.post<UnbindDeviceResult>('/cards/unbind-device', body)
/** 换绑（某台设备改成新机器码，不计入解绑次数） */
export const rebindCard = (body: RebindCardInput) => http.post<RebindCardResult>('/cards/rebind', body)
/** 与列表相同的筛选参数（不分页），text/plain 下载 */
export const exportCards = (q: CardExportQuery, filename = 'cards.txt') =>
  (q as { keys?: string }).keys
    ? http.download('/cards/export', undefined, filename, q)
    : http.download('/cards/export', q, filename)

// ---------------------------------------------------------------- 远程变量

export const listVars = (appId: string) => http.get<AppVar[]>(`/apps/${enc(appId)}/vars`)
export const upsertVar = (appId: string, body: AppVar) => http.put<AppVar>(`/apps/${enc(appId)}/vars`, body)
export const deleteVar = (appId: string, key: string) => http.del<null>(`/apps/${enc(appId)}/vars/${enc(key)}`)
export const importVars = (appId: string, body: VarsImportInput) =>
  http.post<{ imported: number }>(`/apps/${enc(appId)}/vars/import`, body)

// 卡密数据（某张卡自己的一组键值）
export const listCardData = (cardKey: string) => http.get<CardDataItem[]>(`/cards/${enc(cardKey)}/data`)
export const setCardData = (cardKey: string, body: CardDataInput) =>
  http.put<CardDataItem>(`/cards/${enc(cardKey)}/data`, body)
export const deleteCardData = (cardKey: string, key: string) =>
  http.del<null>(`/cards/${enc(cardKey)}/data/${enc(key)}`)

// 版本历史 / 复制应用 / 归属地
export const listAppVersions = (appId: string) => http.get<AppVersion[]>(`/apps/${enc(appId)}/versions`)
export const restoreAppVersion = (appId: string, id: number) =>
  http.post<App>(`/apps/${enc(appId)}/versions/${id}/restore`)
export const deleteAppVersion = (appId: string, id: number) => http.del<null>(`/apps/${enc(appId)}/versions/${id}`)
export const cloneApp = (appId: string, body: AppCloneInput) =>
  http.post<AppCloneResult>(`/apps/${enc(appId)}/clone`, body)
export const lookupIpGeo = (ips: string[]) =>
  http.get<{ enabled: boolean; items: Record<string, string> }>('/ip-geo', { ips: ips.join(',') })

// 用户留言
export const listMessages = (q: MessageQuery) => http.get<Paged<UserMessage> & { pending: number }>('/messages', q)
export const replyMessage = (id: number, reply: string) => http.post<UserMessage>(`/messages/${id}/reply`, { reply })
export const setMessageStatus = (id: number, status: MessageStatus) =>
  http.post<UserMessage>(`/messages/${id}/status`, { status })
export const deleteMessage = (id: number) => http.del<null>(`/messages/${id}`)
export const sendMessage = (body: SendMessageInput) => http.post<UserMessage>('/messages/send', body)

// 代理端公告
export const listAgentNotices = () => http.get<AgentNotice[]>('/agent-notices')
export const createAgentNotice = (body: AgentNoticeInput) => http.post<AgentNotice>('/agent-notices', body)
export const updateAgentNotice = (id: number, body: AgentNoticeInput) =>
  http.put<AgentNotice>(`/agent-notices/${id}`, body)
export const deleteAgentNotice = (id: number) => http.del<null>(`/agent-notices/${id}`)

// 资源文件
export const listResources = (appId: string) => http.get<AppResource[]>(`/apps/${enc(appId)}/resources`)
export const uploadResource = (appId: string, name: string, file: File, remark?: string) =>
  http.upload<AppResource>(`/apps/${enc(appId)}/resources/${enc(name)}`, file, {
    filename: file.name,
    content_type: file.type || 'application/octet-stream',
    remark,
  })
export const updateResourceMeta = (appId: string, id: number, body: ResourceMetaInput) =>
  http.post<AppResource>(`/apps/${enc(appId)}/resources/${id}/meta`, body)
export const deleteResource = (appId: string, id: number) => http.del<null>(`/apps/${enc(appId)}/resources/${id}`)

// 防破解：程序指纹、风险卡密
export const listFingerprints = (appId: string) => http.get<Fingerprint[]>(`/apps/${enc(appId)}/fingerprints`)
export const addFingerprint = (appId: string, body: { sha256: string; version: string; remark: string }) =>
  http.post<Fingerprint>(`/apps/${enc(appId)}/fingerprints`, body)
export const deleteFingerprint = (appId: string, id: number) => http.del<null>(`/apps/${enc(appId)}/fingerprints/${id}`)
export const setIntegrityMode = (appId: string, mode: IntegrityMode) =>
  http.put<App>(`/apps/${enc(appId)}/integrity-mode`, { mode })
export const listRisk = (q: { app_id?: string; hours?: number }) =>
  http.get<{ hours: number; items: RiskCard[] }>('/risk', q)
export const downloadResource = (appId: string, id: number, filename: string) =>
  http.download(`/apps/${enc(appId)}/resources/${id}/download`, undefined, filename)

// 云函数
export const listFunctions = (appId: string) => http.get<CloudFunction[]>(`/apps/${enc(appId)}/functions`)
export const createFunction = (appId: string, body: CloudFunctionInput) =>
  http.post<CloudFunction>(`/apps/${enc(appId)}/functions`, body)
export const updateFunction = (appId: string, id: number, body: CloudFunctionInput) =>
  http.put<CloudFunction>(`/apps/${enc(appId)}/functions/${id}`, body)
export const deleteFunction = (appId: string, id: number) => http.del<null>(`/apps/${enc(appId)}/functions/${id}`)
export const testFunction = (appId: string, body: FunctionTestInput) =>
  http.post<FunctionTestResult>(`/apps/${enc(appId)}/functions/test`, body)

// ---------------------------------------------------------------- 公告

export const listAnnouncements = (appId: string) => http.get<Announcement[]>('/announcements', { app_id: appId })
export const createAnnouncement = (body: AnnouncementInput) => http.post<Announcement>('/announcements', body)
export const updateAnnouncement = (id: number, body: AnnouncementInput) =>
  http.put<Announcement>(`/announcements/${id}`, body)
export const deleteAnnouncement = (id: number) => http.del<null>(`/announcements/${id}`)

// ---------------------------------------------------------------- 黑名单

export const listBlacklist = (q: BlacklistQuery) => http.get<Paged<BlacklistEntry>>('/blacklist', q)
export const createBlacklist = (body: BlacklistInput) => http.post<BlacklistEntry>('/blacklist', body)
export const deleteBlacklist = (id: number) => http.del<null>(`/blacklist/${id}`)

// ---------------------------------------------------------------- 代理

export const listAgents = (q: AgentQuery) => http.get<Paged<Agent>>('/agents', q)
export const getAgentTree = () => http.get<AgentTreeNode[]>('/agents/tree')
export const createAgent = (body: AgentCreateInput) => http.post<Agent>('/agents', body)
export const updateAgent = (id: number, body: AgentUpdateInput) => http.put<Agent>(`/agents/${id}`, body)
/** 软删除（要求已冻结、无未删除的下级、余额为 0） */
export const deleteAgent = (id: number) => http.del<null>(`/agents/${id}`)
/** 回收该代理（不含下级）所有未使用的卡密（删除，不退款） */
export const recycleAgentCards = (id: number) => http.post<RecycleCardsResult>(`/agents/${id}/recycle-cards`)
export const resetAgentPassword = (id: number, password: string) =>
  http.post<null>(`/agents/${id}/password`, { password })
export const adjustAgentBalance = (id: number, body: BalanceAdjustInput) =>
  http.post<BalanceAdjustResult>(`/agents/${id}/balance`, body)
export const getAgentPerms = (id: number) => http.get<AgentPerm[]>(`/agents/${id}/perms`)
export const setAgentPerms = (id: number, perms: AgentPermInput[]) => http.put<null>(`/agents/${id}/perms`, perms)
export const getAgentStats = (id: number) =>
  http.get<AgentStatsDetail>(`/agents/${id}/stats`, { tz_offset: new Date().getTimezoneOffset() })

// ---------------------------------------------------------------- 余额流水

export const listBalanceLogs = (q: BalanceLogQuery) => http.get<Paged<BalanceLog>>('/balance-logs', q)

// ---------------------------------------------------------------- 在线会话 / 日志

/** q 匹配卡号 / 机器码 / IP */
export const listSessions = (q: SessionQuery = {}) => http.get<OnlineSession[]>('/sessions', q)
export const kickSession = (id: string) => http.post<null>(`/sessions/${enc(id)}/kick`)
/** 批量踢下线 */
export const kickSessions = (ids: string[]) => http.post<KickSessionsResult>('/sessions/kick', { ids })
export const listLogs = (q: LogQuery) => http.get<Paged<LogEntry>>('/logs', q)
/** 按同样的筛选条件导出 CSV（最多 10 万行，最新的在前） */
export const exportLogs = (q: LogQuery) => http.download('/logs/export', q, 'authsys-logs.csv')
