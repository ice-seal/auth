import type { Cents, PageQuery } from './common'
import type { AgentTrendPoint } from './agents'
import type { CardFilterQuery, CardStatusFilter } from './cards'

// ---------------------------------------------------------------- 代理端

export interface AgentLoginResult {
  token: string
  username: string
  nickname: string
}

export interface AgentDashboardStats {
  balance: Cents
  today_made: number
  today_spent: Cents
  today_activations: number
  /** 今日逐小时激活数（长度 24，子树内的卡） */
  today_hourly: number[]
  trend: AgentTrendPoint[]
}

export interface AgentCardTypeOption {
  id: number
  name: string
  duration_seconds: number | null
  /** 我的单价（分） */
  price: Cents
  /** 卡种基础价（分） */
  base_price: Cents
  /** 卡号前缀（可为空串） */
  prefix: string
  /** 每张卡带的点数；0 = 不计点 */
  points: number
}

export interface AgentAppOption {
  app_id: string
  name: string
  card_types: AgentCardTypeOption[]
}

export interface MakeCardsInput {
  app_id: string
  card_type_id: number
  count: number
  note?: string
}

export interface MakeCardsResult {
  batch_id: string
  keys: string[]
  cost: Cents
  balance: Cents
}

export type AgentCardScope = 'self' | 'all'

export interface AgentCardQuery extends PageQuery, CardFilterQuery {
  app_id?: string
  status?: CardStatusFilter | ''
  q?: string
  batch_id?: string
  scope?: AgentCardScope
  /** 指定生成者（自己或下级的代理 id），给出时覆盖 scope */
  owner_agent_id?: number
  /** 1 = 含该生成者的整棵子树（配合 owner_agent_id） */
  include_subs?: 1
}

/** 导出：与列表相同的筛选参数（不分页） */
export type AgentCardExportQuery = Omit<AgentCardQuery, keyof PageQuery>

export interface AgentLogQuery extends PageQuery {
  /** 看某个下级的操作；省略 = 我自己 */
  agent_id?: number
}
