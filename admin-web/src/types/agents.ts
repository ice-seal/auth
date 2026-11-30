import type { Cents, Millis, PageQuery } from './common'
import type { CardCounts } from './cards'

// ---------------------------------------------------------------- 代理

/** deleted = 已软删除（列表默认不显示，status=deleted 可查） */
export type AgentStatus = 'enabled' | 'frozen' | 'deleted'
/** 可通过修改接口设置的状态（删除走 DELETE 接口） */
export type AgentEditableStatus = Exclude<AgentStatus, 'deleted'>

/**
 * 代理能力开关
 * ban = 封禁 / 解封；unbind = 解绑 / 换绑；freeze = 冻结 / 解冻；
 * sub_agents = 发展下级（含修改下级、转账、授权）；recycle = 回收下级未用卡；online = 在线用户
 */
export type AgentCap = 'ban' | 'unbind' | 'freeze' | 'sub_agents' | 'recycle' | 'online'

export interface Agent {
  id: number
  username: string
  nickname: string
  status: AgentStatus
  /** 能力开关 */
  caps: AgentCap[]
  parent_id: number | null
  parent_name: string | null
  path: string
  level: number
  balance: Cents
  max_sub_agents: number
  sub_count: number
  expire_at: Millis | null
  note: string
  created_at: Millis
  last_login_at: Millis | null
  last_ip: string | null
  cards_total: number
  activations_30d: number
}

export interface AgentTreeNode extends Agent {
  children: AgentTreeNode[]
}

export interface AgentQuery extends PageQuery {
  q?: string
  /** 0 = 仅一级代理；不传 = 全部 */
  parent_id?: number
  status?: AgentStatus | ''
  /** 排序字段：id | username | balance | level | expire_at | last_login_at | created_at | cards_total */
  sort?: string
  order?: 'asc' | 'desc'
}

export interface AgentCreateInput {
  username: string
  password: string
  nickname: string
  parent_id?: number | null
  max_sub_agents: number
  expire_at?: Millis | null
  note?: string
  /** 缺省 = 全部能力（代理端缺省 = 自己的能力） */
  caps?: AgentCap[]
  /** 初始余额（分，≥0）；管理员端无上限，代理端从自己余额转入 */
  initial_balance?: Cents
  /** 创建时一并设置卡种授权与单价（规则同授权弹窗） */
  perms?: AgentPermInput[]
}

/** 代理端创建下级（无 parent_id）；initial_balance 从自己余额转入下级（分） */
export type SubAgentCreateInput = Omit<AgentCreateInput, 'parent_id'>

export interface AgentUpdateInput {
  nickname?: string
  max_sub_agents?: number
  expire_at?: Millis | null
  note?: string
  status?: AgentEditableStatus
  /** 代理端只能是自己能力的子集 */
  caps?: AgentCap[]
}

/** 回收未使用的卡密（删除，不退款） */
export interface RecycleCardsResult {
  deleted: number
}

/** 授权与单价合一 —— 有行即有该卡种的制卡权限 */
export interface AgentPerm {
  card_type_id: number
  app_id: string
  app_name: string
  card_type_name: string
  /** 卡种基础价（分） */
  base_price: Cents
  /** 上级给该代理定的单价（分）；null = 按基础价 */
  price: Cents | null
}

/** 全量替换；price = null 表示按基础价 */
export interface AgentPermInput {
  card_type_id: number
  price: Cents | null
}

export interface AgentTrendPoint {
  date: string
  made: number
  activations: number
  spent: Cents
}

export interface AgentStatsDetail {
  cards: CardCounts
  activations_30d: number
  spent_30d: Cents
  trend: AgentTrendPoint[]
}

export interface BalanceAdjustInput {
  /** 正 = 充值 / 转给下级，负 = 扣回 / 撤回 */
  amount: Cents
  note?: string
}

export interface BalanceAdjustResult {
  balance: Cents
}

export interface TransferResult {
  balance: Cents
  sub_balance: Cents
}

// ---------------------------------------------------------------- 余额流水

export type BalanceLogType = 'recharge' | 'adjust' | 'make_cards' | 'transfer_in' | 'transfer_out' | 'refund'
export type BalanceOperatorType = 'admin' | 'agent' | 'system'

export interface BalanceLog {
  id: number
  agent_id: number
  agent_name: string
  type: BalanceLogType
  amount: Cents
  balance_before: Cents
  balance_after: Cents
  operator_type: BalanceOperatorType
  operator_id: number | null
  operator_name: string | null
  ref: string | null
  note: string
  created_at: Millis
}

export interface BalanceLogQuery extends PageQuery {
  agent_id?: number
  type?: BalanceLogType | ''
}
