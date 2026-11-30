import type { Cents } from './common'

// ---------------------------------------------------------------- 卡种

export interface CardType {
  id: number
  app_id: string
  name: string
  /** null = 永久 */
  duration_seconds: number | null
  price: Cents
  agent_allowed: boolean
  enabled: boolean
  sort: number
  /** 每张卡最多绑定的设备数（1-100） */
  max_devices: number
  /** 卡号前缀（最多 8 位字母数字，制卡时自动带上） */
  prefix: string
  /** 周期免费解绑：每个周期免费次数 / 周期天数（0 = 不启用） */
  free_unbinds: number
  free_unbind_period_days: number
  /** 每张卡带的点数；0 = 不计点（纯计时卡） */
  points: number
  cards_count: number
}

export interface CardTypeInput {
  app_id: string
  name: string
  duration_seconds: number | null
  price: Cents
  agent_allowed: boolean
  enabled: boolean
  sort: number
  max_devices: number
  /** 卡号前缀（0-8 位字母数字，可为空串） */
  prefix: string
  /** 周期免费解绑（两项都 > 0 才启用） */
  free_unbinds: number
  free_unbind_period_days: number
  /** 每张卡带的点数；0 = 不计点。只影响之后生成的卡 */
  points: number
}

export type CardTypeUpdateInput = Omit<CardTypeInput, 'app_id'>
