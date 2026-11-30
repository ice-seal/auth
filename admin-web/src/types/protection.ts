import type { Millis, PageQuery } from './common'

// ---------------------------------------------------------------- 防破解

export type IntegrityMode = 'off' | 'log' | 'enforce'

export interface Fingerprint {
  id: number
  app_id: string
  sha256: string
  version: string
  remark: string
  created_at: Millis
}

export interface RiskCard {
  card_key: string
  app_id: string | null
  ips: number
  logins: number
  kicks: number
  device_limit: number
  unbinds: number
  integrity_fails: number
  reports: number
  /** 云函数调用超出每日上限的次数（每张卡每个函数每天记一次） */
  func_limits: number
  /** 客户端提醒可疑环境的次数（没有封卡的那种上报） */
  warns: number
  last_at: Millis
  /** 服务端给出的可疑原因（中文） */
  reasons: string[]
}

// ---------------------------------------------------------------- 试用记录

/** 试用记录状态（按机器码试用，不生成卡密） */
export type TrialStatus = 'trialing' | 'expired' | 'blacklisted'

/** 试用记录（每个机器码在每个应用下一条，不对应任何卡密） */
export interface TrialRecord {
  id: number
  app_id: string
  hwid: string
  /** 试用开始时间 */
  created_at: Millis
  /** 试用到期 */
  expire_at: Millis
  status: TrialStatus
  last_login_at: Millis | null
  last_ip: string | null
  login_count: number
  /** 当前是否有在线的试用会话 */
  online: boolean
}

export interface TrialQuery extends PageQuery {
  /** 匹配机器码 */
  q?: string
  status?: TrialStatus | ''
}

// ---------------------------------------------------------------- 黑名单

export type BlacklistType = 'ip' | 'hwid'

export type BlacklistKind = 'black' | 'white'

export interface BlacklistEntry {
  id: number
  /** null = 全局 */
  app_id: string | null
  type: BlacklistType
  value: string
  note: string
  expire_at: Millis | null
  created_at: Millis
  /** black 拉黑；white 白名单（同值的拉黑对它无效，白名单 IP 不限流） */
  list: BlacklistKind
}

export interface BlacklistQuery extends PageQuery {
  app_id?: string
  type?: BlacklistType | ''
  q?: string
  list?: BlacklistKind | ''
}

export interface BlacklistInput {
  /** null = 全局 */
  app_id: string | null
  type: BlacklistType
  value: string
  note?: string
  expire_at?: Millis | null
  list?: BlacklistKind
}
