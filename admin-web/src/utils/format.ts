import type {
  AdminRole,
  AgentCap,
  AgentStatus,
  AnnouncementType,
  AppStatus,
  BalanceLogType,
  Card,
  CardFrozenBy,
  CardStatusFilter,
  OperatorType,
} from '@/types'

/** Element Plus el-tag 的 type */
export type TagType = 'primary' | 'success' | 'info' | 'warning' | 'danger'

export interface Labeled {
  label: string
  type: TagType
}

/** 毫秒时间戳 → 本地时间字符串；空值显示 '-' */
export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '-'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function fmtTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms === 0) return '-'
  return new Date(Number(ms)).toLocaleString('zh-CN', { hour12: false })
}

/** 分 → "12.00" */
export function fmtMoney(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || Number.isNaN(Number(cents))) return '-'
  return (Number(cents) / 100).toFixed(2)
}

/** 分 → "+12.00" / "-3.00" */
export function fmtSignedMoney(cents: number): string {
  return (cents > 0 ? '+' : '') + fmtMoney(cents)
}

/** 秒 → "1天2小时"；null → '永久' */
export function fmtDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return '永久'
  if (sec <= 0) return '0'
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  return (d ? d + '天' : '') + (h ? h + '小时' : '') + (!d && m ? m + '分' : '') || '<1分'
}

export function shortHwid(hwid: string | null | undefined, len = 12): string {
  if (!hwid) return '-'
  return hwid.length > len ? hwid.slice(0, len) + '…' : hwid
}

// ---------------------------------------------------------------- 卡密状态

export const CARD_STATUS_OPTIONS: { value: CardStatusFilter; label: string }[] = [
  { value: 'unused', label: '未使用' },
  { value: 'activated', label: '已激活' },
  { value: 'expired', label: '已到期' },
  { value: 'banned', label: '封禁' },
  { value: 'frozen', label: '冻结中' },
]

/** 冻结来源 */
export const FROZEN_BY_LABEL: Record<CardFrozenBy, string> = {
  card: '单卡冻结',
  app: '应用冻结',
}

type CardTimeFields = Pick<Card, 'status' | 'expire_at'> &
  Partial<Pick<Card, 'frozen_by' | 'frozen_remaining_ms' | 'duration_seconds'>>

/** 是否冻结中（frozen_by 非 null） */
function isCardFrozen(c: Partial<Pick<Card, 'frozen_by'>>): boolean {
  return !!c.frozen_by
}

/**
 * 卡密的显示状态（已到期由 expire_at 推导）。
 * 冻结中的卡计时停止，不按 expire_at 判断到期，而以冻结时剩余时长为准；
 * 「已冻结」标签由调用方另行显示。
 */
export function cardStatus(c: CardTimeFields): Labeled & { key: CardStatusFilter } {
  if (c.status === 'banned') return { key: 'banned', label: '封禁', type: 'danger' }
  if (c.status === 'unused') return { key: 'unused', label: '未使用', type: 'info' }
  if (isCardFrozen(c)) {
    const left = c.frozen_remaining_ms
    if (left !== null && left !== undefined && left <= 0) return { key: 'expired', label: '已到期', type: 'warning' }
    return { key: 'activated', label: '已激活', type: 'success' }
  }
  if (c.expire_at !== null && c.expire_at <= Date.now()) return { key: 'expired', label: '已到期', type: 'warning' }
  return { key: 'activated', label: '已激活', type: 'success' }
}

/** 到期时间列（冻结中的计时卡到期时间待解冻后重新计算） */
export function cardExpireText(c: CardTimeFields & Pick<Card, 'duration_seconds'>): string {
  if (c.status === 'unused') return '激活后 ' + fmtDuration(c.duration_seconds)
  if (c.expire_at === null) return '永久'
  if (isCardFrozen(c)) return '冻结中，解冻后顺延'
  return fmtTime(c.expire_at)
}

/** 冻结时剩余时长（不含「已冻结」后缀）；未激活 '-'，永久卡 '永久' */
export function cardFrozenRemainText(c: CardTimeFields): string {
  if (c.status === 'unused') return '-'
  const left = c.frozen_remaining_ms
  if (left === null || left === undefined) return c.expire_at === null || c.duration_seconds === null ? '永久' : '-'
  const sec = Math.floor(left / 1000)
  return sec <= 0 ? '已到期' : fmtDuration(sec)
}

/** 剩余时长列（冻结中的卡显示冻结时剩余时长，后缀由调用方显示） */
export function cardRemainText(c: CardTimeFields): string {
  if (isCardFrozen(c)) return cardFrozenRemainText(c)
  if (c.status === 'unused') return '-'
  if (c.expire_at === null) return '永久'
  const left = Math.floor((c.expire_at - Date.now()) / 1000)
  return left <= 0 ? '已到期' : fmtDuration(left)
}

/** 设备占用：「1 / 2」 */
export function cardDevicesText(c: Pick<Card, 'device_count' | 'max_devices'>): string {
  return `${c.device_count ?? 0} / ${c.max_devices ?? 1}`
}

/** 秒 → 小时数（最多 1 位小数） */
export function secondsToHours(sec: number | null | undefined): number {
  if (!sec) return 0
  return Math.round((sec / 3600) * 10) / 10
}

// ---------------------------------------------------------------- 其他枚举

export const APP_STATUS: Record<AppStatus, Labeled> = {
  enabled: { label: '启用', type: 'success' },
  disabled: { label: '停用', type: 'danger' },
  maintenance: { label: '维护', type: 'warning' },
}

export const ROLE_LABEL: Record<AdminRole, Labeled> = {
  super_admin: { label: '超级管理员', type: 'danger' },
  admin: { label: '管理员', type: 'primary' },
  viewer: { label: '只读', type: 'info' },
}

const AGENT_STATUS: Record<AgentStatus, Labeled> = {
  enabled: { label: '正常', type: 'success' },
  frozen: { label: '冻结', type: 'danger' },
  deleted: { label: '已删除', type: 'info' },
}

/** 代理显示状态：已删除 / 冻结 / 已到期 / 正常 */
export function agentStatus(a: { status: AgentStatus; expire_at: number | null }): Labeled {
  if (a.status === 'deleted') return AGENT_STATUS.deleted
  if (a.status === 'frozen') return AGENT_STATUS.frozen
  if (a.expire_at !== null && a.expire_at <= Date.now()) return { label: '已到期', type: 'warning' }
  return AGENT_STATUS.enabled
}

/** 代理能力（显示顺序） */
export const AGENT_CAPS: readonly AgentCap[] = ['ban', 'unbind', 'freeze', 'sub_agents', 'recycle', 'online']

export const AGENT_CAP_LABEL: Record<AgentCap, string> = {
  ban: '封禁/解封',
  unbind: '解绑/换绑',
  freeze: '冻结/解冻',
  sub_agents: '发展下级',
  recycle: '回收未用卡',
  online: '在线用户',
}

/** 能力列表 → 按标准顺序排列的中文名（未知值原样显示） */
export function capLabels(caps: readonly string[] | null | undefined): string[] {
  const set = new Set(caps ?? [])
  const known = AGENT_CAPS.filter((c) => set.has(c)).map((c) => AGENT_CAP_LABEL[c])
  const unknown = [...set].filter((c) => !(AGENT_CAPS as readonly string[]).includes(c))
  return [...known, ...unknown]
}

export const ANNOUNCEMENT_TYPE: Record<AnnouncementType, Labeled> = {
  info: { label: '普通', type: 'info' },
  warning: { label: '警告', type: 'warning' },
  popup: { label: '弹窗', type: 'danger' },
}

export const BALANCE_TYPE: Record<BalanceLogType, Labeled> = {
  recharge: { label: '充值', type: 'success' },
  adjust: { label: '调整 / 扣回', type: 'warning' },
  make_cards: { label: '制卡扣费', type: 'primary' },
  transfer_in: { label: '上级转入', type: 'success' },
  transfer_out: { label: '转给下级', type: 'info' },
  refund: { label: '退款', type: 'success' },
}

export const OPERATOR_TYPE: Record<OperatorType, Labeled> = {
  admin: { label: '管理员', type: 'danger' },
  agent: { label: '代理', type: 'primary' },
  client: { label: '客户端', type: 'info' },
  system: { label: '系统', type: 'warning' },
}

/** 日志 action 名称；未知的直接显示原值 */
export const ACTION_NAME: Record<string, string> = {
  login: '登录',
  activate: '激活',
  logout: '退出',
  unbind: '解绑',
  kick_other: '踢出其他会话',
  login_device_bind: '绑定新设备',
  login_device_limit: '设备数已满',
  trial_start: '开始试用',
  trial_login: '试用登录',
  admin_trial_reset: '重置试用',
  unbind_device: '解绑设备',
  admin_login: '管理员登录',
  admin_login_fail: '管理员登录失败',
  admin_app_create: '创建应用',
  install_finish: '完成安装',
  admin_app_update: '修改应用',
  admin_app_delete: '删除应用',
  rebind: '换绑设备',
  agent_delete: '删除代理',
  agent_recycle_cards: '回收未用卡',
  agent_kick: '代理踢下线',
  app_freeze: '冻结应用',
  app_unfreeze: '解冻应用',
  admin_cards_generate: '生成卡密',
  admin_cards_import: '导入卡密',
  admin_cards_add_time: '批量补时',
  admin_kick: '踢出会话',
  agent_login: '代理登录',
  agent_login_fail: '代理登录失败',
  agent_make_cards: '代理制卡',
  cards_batch: '卡密批量操作',
  points_consume: '扣点',
  points_refund: '扣点退回（云函数出错）',
  admin_card_data_set: '设置卡密数据',
  admin_card_data_delete: '删除卡密数据',
  agent_create: '创建代理',
  agent_update: '修改代理',
  agent_balance: '代理余额调整',
  agent_transfer: '代理转账',
  agent_perms: '代理权限变更',
  agent_reset_password: '重置代理密码',
  login_blacklisted: '黑名单拒绝登录',
  client_report: '客户端上报异常（封卡 + 拉黑机器码）',
  integrity_fail: '程序指纹不符',
  client_warn: '客户端提醒可疑环境（未封卡）',
  func_limit: '云函数调用超出每日上限',
  admin_fingerprint_add: '登记程序指纹',
  admin_fingerprint_delete: '删除程序指纹',
  admin_integrity_mode: '修改指纹校验模式',
  admin_card_type_create: '创建卡种',
  admin_card_type_update: '修改卡种',
  admin_card_type_delete: '删除卡种',
  admin_var_set: '设置变量',
  admin_var_delete: '删除变量',
  admin_announcement_create: '创建公告',
  admin_announcement_update: '修改公告',
  admin_announcement_delete: '删除公告',
  admin_function_create: '创建云函数',
  admin_function_update: '修改云函数',
  admin_function_delete: '删除云函数',
  admin_resource_put: '上传资源文件',
  admin_resource_update: '修改资源文件',
  admin_resource_delete: '删除资源文件',
  feedback: '用户留言',
  admin_message_reply: '回复留言',
  admin_message_status: '留言状态变更',
  admin_message_delete: '删除留言',
  admin_message_send: '后台发送消息',
  admin_unbind_all: '整应用清理绑定',
  admin_vars_import: '批量导入变量',
  admin_app_clone: '复制应用',
  admin_app_version_restore: '恢复版本设置',
  admin_app_version_delete: '删除版本记录',
  admin_agent_notice_create: '创建代理端公告',
  admin_agent_notice_update: '修改代理端公告',
  admin_agent_notice_delete: '删除代理端公告',
  admin_blacklist_add: '添加黑名单',
  admin_blacklist_remove: '移除黑名单',
  admin_sign_key_standby: '生成备用签名密钥',
  admin_sign_key_promote: '备用签名密钥转正',
  admin_sign_key_promote_fail: '签名密钥转正被拒（密码错误）',
  admin_reauth_fail: '管理员操作被拒（确认身份时密码错误）',
  admin_password: '管理员修改自己的密码',
  admin_password_fail: '管理员修改密码失败（原密码错误）',
  agent_password: '代理修改自己的密码',
  agent_password_fail: '代理修改密码失败（原密码错误）',
  cards_export: '导出卡密',
  admin_create: '创建管理员',
  admin_update: '修改管理员',
  admin_delete: '删除管理员',
}

export function actionName(action: string): string {
  return ACTION_NAME[action] ?? action
}

/** el-date-picker 快捷选项 */
export const DATE_SHORTCUTS = [
  { text: '7 天后', value: () => new Date(Date.now() + 7 * 86400e3) },
  { text: '30 天后', value: () => new Date(Date.now() + 30 * 86400e3) },
  { text: '90 天后', value: () => new Date(Date.now() + 90 * 86400e3) },
  { text: '1 年后', value: () => new Date(Date.now() + 365 * 86400e3) },
]
