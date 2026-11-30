/**
 * 各张表的行类型，以及贴着类型的纯常量 / 纯函数（代理能力列表等）。不碰数据库。
 */

export type AdminRole = 'super_admin' | 'admin' | 'viewer';

export interface AdminRow {
  pass_changed_at: number | null;
  id: number;
  username: string;
  pass_hash: string;
  role: AdminRole;
  last_login_at: number | null;
  created_at: number;
}

export interface AppRow {
  id: number;
  app_id: string;
  name: string;
  status: 'enabled' | 'disabled' | 'maintenance';
  maintenance_msg: string;
  latest_version: string;
  min_version: string;
  force_update: number;
  update_url: string;
  update_notes: string;
  update_md5: string;
  heartbeat_interval: number;
  allow_multi_login: number;
  max_unbinds: number;
  unbind_deduct_hours: number;
  trial_enabled: number;
  trial_seconds: number;
  /** 程序指纹校验 off | log | enforce（见 services/protect.ts） */
  integrity_mode: string;
  frozen_at: number | null;
  vars_version: number;
  created_at: number;
}

export interface CardTypeRow {
  id: number;
  app_id: string;
  name: string;
  duration_seconds: number | null;
  price: number;
  agent_allowed: number;
  enabled: number;
  sort: number;
  max_devices: number;
  prefix: string;
  /** 每个周期免费解绑次数 / 周期天数（0 = 不启用） */
  free_unbinds: number;
  free_unbind_period_days: number;
  /** 每张卡带的点数；0 = 不计点（纯计时卡） */
  points: number;
  created_at: number;
}

export const ALL_CAPS = ['ban', 'unbind', 'freeze', 'sub_agents', 'recycle', 'online'] as const;
export type AgentCap = (typeof ALL_CAPS)[number];

export function parseCaps(raw: string): AgentCap[] {
  try {
    const arr = JSON.parse(raw || '[]');
    if (Array.isArray(arr)) return arr.filter((c): c is AgentCap => (ALL_CAPS as readonly string[]).includes(c));
  } catch {
    /* fallthrough */
  }
  return [];
}

export interface AgentRow {
  id: number;
  username: string;
  pass_hash: string;
  nickname: string;
  status: 'enabled' | 'frozen' | 'deleted';
  parent_id: number | null;
  path: string;
  level: number;
  balance: number;
  frozen_op: string | null;
  pass_changed_at: number | null;
  max_sub_agents: number;
  expire_at: number | null;
  note: string;
  caps: string;
  last_login_at: number | null;
  last_ip: string | null;
  created_at: number;
}

export interface AgentCardTypeRow {
  id: number;
  agent_id: number;
  card_type_id: number;
  price: number | null;
}

export interface CardRow {
  id: number;
  app_id: string;
  card_key: string;
  card_type: string;
  card_type_id: number | null;
  duration_seconds: number | null;
  status: 'unused' | 'active' | 'banned';
  activated_at: number | null;
  expire_at: number | null;
  unbind_count: number;
  note: string;
  batch_id: string;
  last_login_at: number | null;
  last_ip: string | null;
  login_count: number;
  owner_agent_id: number | null;
  cost: number;
  max_devices: number;
  frozen_by: 'card' | 'app' | null;
  frozen_at: number | null;
  frozen_remaining_ms: number | null;
  ban_until: number | null;
  banned_by: string | null;
  ban_reason: string | null;
  frozen_op: string | null;
  /** 单卡追加的解绑次数；有效上限 = 应用上限 + 本值（应用不限时仍不限） */
  extra_unbinds: number;
  /** 封禁时勾选了「解封补时间」（封禁同时冻结，解封自动解冻） */
  ban_freeze: number;
  /** 周期免费解绑：当前周期序号与本周期已用的免费次数 */
  period_idx: number | null;
  period_free_used: number;
  /** 剩余点数；NULL = 不计点的卡（纯计时卡）。points_total 是发卡时的点数加上后台补的，重置时恢复到它 */
  points: number | null;
  points_total: number | null;
  created_at: number;
}

export interface TrialRow {
  id: number;
  app_id: string;
  hwid: string;
  created_at: number;
  expire_at: number;
  last_login_at: number | null;
  last_ip: string | null;
  login_count: number;
}

export interface CardDeviceRow {
  id: number;
  card_id: number;
  hwid: string;
  bound_at: number;
  last_login_at: number | null;
  last_ip: string | null;
  login_count: number;
}

export interface VariableRow {
  id: number;
  app_id: string;
  key: string;
  value: string;
  remark: string;
  /** 定时生效（ms），NULL = 立即；未到时间客户端拿不到 */
  start_at: number | null;
  /** 是否也发给试用会话（0 = 只发给持卡登录的会话） */
  trial_visible: number;
}

export interface AppVersionRow {
  id: number;
  app_id: string;
  version: string;
  min_version: string;
  force_update: number;
  update_url: string;
  update_notes: string;
  update_md5: string;
  created_at: number;
  created_by: string;
}

export interface CloudFunctionRow {
  id: number;
  app_id: string;
  name: string;
  code: string;
  enabled: number;
  timeout_ms: number;
  /** 每张卡（试用会话按 IP）每天最多调用次数，0 = 不限 */
  daily_limit: number;
  /** 每次调用扣多少点（只对计点卡生效；计时卡不扣，试用会话不能调用）；0 = 不扣 */
  cost: number;
  remark: string;
  call_count: number;
  last_called_at: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

/** 卡密数据——每张卡自己的一组键值。locked = 1 的只有后台能改，客户端只读 */
export interface CardDataRow {
  card_id: number;
  key: string;
  value: string;
  locked: number;
  updated_at: number;
}

export interface MessageRow {
  id: number;
  app_id: string;
  card_key: string | null;
  hwid: string;
  ip: string;
  contact: string;
  content: string;
  status: 'pending' | 'replied' | 'closed';
  reply: string | null;
  replied_at: number | null;
  replied_by: string | null;
  /** 1 = 后台主动发给用户的消息（content 即管理员的话） */
  from_admin: number;
  created_at: number;
}

export interface AgentNoticeRow {
  id: number;
  title: string;
  content: string;
  type: 'info' | 'warning' | 'popup';
  enabled: number;
  sort: number;
  start_at: number | null;
  end_at: number | null;
  created_at: number;
}

export interface ResourceRow {
  id: number;
  app_id: string;
  name: string;
  filename: string;
  size: number;
  md5: string;
  content_type: string;
  /** 内容文件的 SHA-256（<数据目录>/resources/<哈希>） */
  blob_sha256: string;
  enabled: number;
  remark: string;
  created_at: number;
  updated_at: number;
}

export interface AnnouncementRow {
  id: number;
  app_id: string;
  title: string;
  content: string;
  type: 'info' | 'warning' | 'popup';
  enabled: number;
  sort: number;
  start_at: number | null;
  end_at: number | null;
  created_at: number;
}

export interface BlacklistRow {
  id: number;
  app_id: string | null;
  type: 'ip' | 'hwid';
  value: string;
  note: string;
  expire_at: number | null;
  created_at: number;
  /** black = 拉黑；white = 白名单（同值的黑名单对它无效，白名单 IP 还不限流） */
  list: 'black' | 'white';
}

export interface BalanceLogRow {
  id: number;
  agent_id: number;
  type: string;
  amount: number;
  balance_before: number;
  balance_after: number;
  operator_type: string;
  operator_id: number | null;
  operator_name: string;
  ref: string;
  note: string;
  created_at: number;
}
