import type { Millis, PageQuery } from './common'

// ---------------------------------------------------------------- 在线会话 / 日志

/** 驼峰字段 */
export interface OnlineSession {
  id: string
  /** 试用会话为 null */
  cardKey: string | null
  /** 是否试用会话（按机器码试用，无卡密） */
  trial: boolean
  appId: string
  version: string | null
  ip: string
  hwid: string | null
  createdAt: Millis
  lastSeen: Millis
  kickedCode?: number | null
}

/** 在线会话筛选（q 匹配卡号 / 机器码 / IP） */
export interface SessionQuery {
  app_id?: string
  q?: string
}

/** 批量踢下线结果 */
export interface KickSessionsResult {
  kicked: number
}

export type OperatorType = 'admin' | 'agent' | 'client' | 'system'

export interface LogEntry {
  id: number
  app_id: string | null
  card_key: string | null
  action: string
  ip: string | null
  detail: string | null
  operator_type: OperatorType | null
  operator_id: number | null
  operator_name: string | null
  created_at: Millis
}

export interface LogQuery extends PageQuery {
  app_id?: string
  card_key?: string
  action?: string
  operator_type?: OperatorType | ''
}
