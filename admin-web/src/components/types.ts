/** 共享组件使用的类型 */
import type { AgentCap, AgentPermInput } from '@/types'

/** TrendChart 的系列定义 */
export interface TrendSeries<K> {
  key: K
  label: string
  color: string
  /** 值为「分」，提示中按金额显示 */
  money?: boolean
}

/** 可授权的应用 / 卡种 */
export interface PermCardTypeOption {
  id: number
  name: string
  duration_seconds: number | null
  /** 卡种基础价（分）；未传时由已有权限的 base_price 补全 */
  base_price?: number
  /** 卡号前缀（可为空串） */
  prefix?: string
  /** 参考价（分），显示在卡种旁（代理端为「我的单价」）；不传则不显示 */
  ref_price?: number
  /** 不可授权（未允许代理 / 已停用）；已有的授权仍保留 */
  disabled?: boolean
}
export interface PermAppOption {
  app_id: string
  name: string
  card_types: PermCardTypeOption[]
}

/** AgentFormDialog 提交的数据 */
export interface AgentFormData {
  username: string
  password: string
  nickname: string
  parent_id: number | null
  max_sub_agents: number
  expire_at: number | null
  note: string
  /** 初始余额（分；代理端新建下级时从自己余额转入，管理端新建也可填）；null = 不设 */
  initial_balance: number | null
  /**
   * 能力。新建时为所选能力；编辑时未改动为 null（不提交，避免误删超出可授予范围的能力）
   */
  caps: AgentCap[] | null
  /** 新建时一并设置的卡种授权与单价；未加载授权选项 / 编辑时为 null（不提交） */
  perms: AgentPermInput[] | null
}

/** BanUntilForm 发出的值：until 永久 = null、期限 = 到期时间（未选为 undefined）；note 为封禁原因（空串 = 未填） */
export interface BanUntilValue {
  until: number | null | undefined
  note: string
  /** 封禁期间不计时，解封补时间（封禁同时冻结，解封自动解冻） */
  freeze: boolean
}
