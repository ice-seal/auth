import type { Cents, Millis, PageQuery, Paged } from './common'

// ---------------------------------------------------------------- 卡密

/** 数据库中存储的状态；「已到期」由 expire_at 推导 */
export type CardStatus = 'unused' | 'active' | 'banned'
/** 列表的状态筛选：除了库里的三种状态，还有 activated = 激活过的卡（含已到期 / 冻结）、expired = 已到期、frozen = 冻结中（任意来源） */
export type CardStatusFilter = CardStatus | 'activated' | 'expired' | 'frozen'

export interface CardCounts {
  total: number
  unused: number
  /** 激活过的卡（activated_at 非空，含已到期 / 冻结 / 已封） */
  activated: number
  active: number
  expired: number
  banned: number
  /** 已冻结 */
  frozen: number
}

/** 冻结来源；card = 单卡冻结，app = 应用冻结 */
export type CardFrozenBy = 'card' | 'app'

/** 卡密已绑定的设备 */
export interface CardDevice {
  hwid: string
  bound_at: Millis
  last_login_at: Millis | null
  last_ip: string | null
  login_count: number
}

export interface Card {
  id: number
  app_id: string
  card_key: string
  /** 卡种名称快照 */
  card_type: string
  card_type_id: number | null
  duration_seconds: number | null
  status: CardStatus
  /** 有期限封禁的到期时间（null = 永久 / 未封禁），到期自动解封 */
  ban_until: Millis | null
  /** 封禁原因（封禁时填写的备注；未封禁 / 未填为 null） */
  ban_reason: string | null
  /** 封禁来源 null | 'admin' | 'agent:<id>'（代理只能解除自己或子树做的封禁） */
  banned_by: string | null
  /** 冻结来源 null | 'admin' | 'agent:<id>' | 'app' */
  frozen_op: string | null
  /** 冻结来源；非 null 即冻结中 */
  frozen_by: CardFrozenBy | null
  /** 冻结时间 */
  frozen_at: Millis | null
  /** 冻结时的剩余时长（毫秒；永久卡 / 未激活卡为 null） */
  frozen_remaining_ms: number | null
  activated_at: Millis | null
  expire_at: Millis | null
  unbind_count: number
  /** 单卡追加的解绑次数（可为负） */
  extra_unbinds: number
  /** 有效解绑上限 = 应用上限 + 单卡追加；-1 = 不限 */
  max_unbinds: number
  /** 剩余点数与总点数；null = 不计点的卡（纯计时卡） */
  points: number | null
  points_total: number | null
  note: string
  batch_id: string
  last_login_at: Millis | null
  last_ip: string | null
  login_count: number
  owner_agent_id: number | null
  owner_agent_name: string | null
  cost: Cents | null
  created_at: Millis
  /** 最多可绑定设备数 */
  max_devices: number
  /** 当前已绑定设备数 */
  device_count: number
  /** 已绑定设备 */
  devices: CardDevice[]
}

/** 时间筛选字段（created = 生成时间，activated = 激活时间，后者只含已激活的卡） */
export type CardTimeField = 'created' | 'activated'

/** 卡密列表 / 导出共用的卡种与时间筛选 */
export interface CardFilterQuery {
  card_type_id?: number
  /** Unix 毫秒，按 time_field 指定的时间筛选 */
  from?: Millis
  to?: Millis
  /** 缺省 created */
  time_field?: CardTimeField
  /** 1 = 排除已封禁的卡 */
  exclude_banned?: 1
  /** 排序字段：id | created_at | activated_at | expire_at | last_login_at | login_count | unbind_count | status | card_type | cost | card_key */
  sort?: string
  order?: 'asc' | 'desc'
}

/** 卡密列表响应：分页 + 当前筛选下已激活（activated_at 非空）的卡数 */
export interface CardPage extends Paged<Card> {
  activated: number
}

export interface AdminCardQuery extends PageQuery, CardFilterQuery {
  app_id?: string
  status?: CardStatusFilter | ''
  q?: string
  batch_id?: string
  /** 只看这些卡号（逗号 / 换行分隔，最多 1000 个） */
  keys?: string
  /** -1 = 仅管理员生成 */
  owner_agent_id?: number
  /** 1 = 含该生成者的全部下级（配合 owner_agent_id 为某代理） */
  include_subs?: 1
}

// ---------------------------------------------------------------- 导入 / 批量补时

export interface ImportCardItem {
  card_key: string
  card_type?: string
  activated_at?: number | null
  expire_at?: number | null
  hwid?: string
  note?: string
}

export interface ImportCardsInput {
  app_id: string
  default_card_type_id?: number
  note?: string
  items: ImportCardItem[]
}

export interface ImportCardsResult {
  batch_id: string
  imported: number
  activated: number
  skipped: { index: number; card_key: string; reason: string }[]
}

export type BulkAddTimeScope = 'type' | 'active' | 'keys'

export interface BulkAddTimeInput {
  app_id: string
  scope: BulkAddTimeScope
  hours: number
  card_type_id?: number
  keys?: string
  include_expired?: boolean
}

export interface BulkAddTimeResult {
  matched: number
  affected: number
}

export type AdminCardAction =
  | 'ban'
  | 'unban'
  | 'unbind'
  | 'delete'
  | 'add_time'
  | 'set_note'
  | 'reset'
  | 'set_devices'
  | 'freeze'
  | 'unfreeze'
  /** 增减该卡的解绑次数 */
  | 'add_unbinds'
  /** 给计点卡补点 / 扣点 */
  | 'add_points'
/** delete 仅删除未使用的卡（需要 recycle 能力，不退款）；add_unbinds 需要 unbind 能力 */
export type AgentCardAction = 'ban' | 'unban' | 'unbind' | 'set_note' | 'freeze' | 'unfreeze' | 'delete' | 'add_unbinds'

export interface AdminCardBatchInput {
  keys: string[]
  action: AdminCardAction
  hours?: number
  /** set_note 的备注；ban / unban 时为封禁 / 解封原因（≤200 字） */
  note?: string
  /** set_devices 时必填（1-100） */
  max_devices?: number
  /** add_unbinds 时必填（±1000，非 0） */
  unbinds?: number
  /** add_points 时必填（非 0，负数为扣除） */
  points?: number
  /** ban 时封禁同时冻结，解封自动解冻（解封补时间） */
  freeze?: boolean
  /** ban 的封禁到期时间（不传 = 永久） */
  ban_until?: Millis
}

export interface AgentCardBatchInput {
  keys: string[]
  action: AgentCardAction
  /** set_note 的备注；ban / unban 时为封禁 / 解封原因（≤200 字） */
  note?: string
  /** add_unbinds 时必填（±1000，非 0） */
  unbinds?: number
  /** ban 时封禁同时冻结，解封自动解冻；需要 freeze 能力 */
  freeze?: boolean
  /** ban 的封禁到期时间（不传 = 永久） */
  ban_until?: Millis
}

export interface BatchResult {
  affected: number
}

/** 解绑某一台设备 */
export interface UnbindDeviceInput {
  card_key: string
  hwid: string
}

export interface UnbindDeviceResult {
  device_count: number
}

/** 换绑（把某台已绑定设备改成新机器码，不计入解绑次数）；卡只绑了一台时 old_hwid 可省略 */
export interface RebindCardInput {
  card_key: string
  new_hwid: string
  old_hwid?: string
}

export interface RebindCardResult {
  devices: CardDevice[]
}

export interface GenerateCardsInput {
  app_id: string
  card_type_id: number
  count: number
  note?: string
}

export interface GenerateCardsResult {
  batch_id: string
  keys: string[]
}

/** 导出：与列表相同的筛选参数（不分页） */
export type CardExportQuery = Omit<AdminCardQuery, keyof PageQuery>

/** 卡密数据——某张卡自己的一组键值。locked 的条目客户端只读 */
export interface CardDataItem {
  key: string
  value: string
  locked: boolean
  updated_at: Millis
}

export interface CardDataInput {
  key: string
  value: string
  /** 不带 = 锁定 */
  locked?: boolean
}
