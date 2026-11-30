import type { Cents } from './common'
import type { CardCounts } from './cards'

// ---------------------------------------------------------------- 统计

export interface AdminTrendPoint {
  date: string
  activations: number
  logins: number
  made: number
}

export interface PerAppStat {
  app_id: string
  name: string
  cards: number
  online: number
}

export interface AdminStats {
  apps: number
  online: number
  agents: number
  /** 试用次数（试用记录数） */
  trials: number
  cards: CardCounts
  today_logins: number
  today_activations: number
  today_agent_sales: Cents
  /** 今日逐小时激活数（长度 24） */
  today_hourly: number[]
  trend: AdminTrendPoint[]
  per_app: PerAppStat[]
}
