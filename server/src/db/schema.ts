/**
 * 建表语句：一个全新的库从这里一次得到完整的当前结构。
 * 改结构时两处都要动：这里改成改完之后的样子，同时在 migrations.ts 里加一条迁移给已有的库用。
 *
 * 由 migrate() 在确认是空库之后调用（不在导入本模块时执行：拿旧版本程序去开一个新结构的库时，不能先把表建出来再拒绝启动）。
 */
import { db } from './connection.js';

export function applyBaseSchema(): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',              -- super_admin | admin | viewer
  last_login_at INTEGER,
  pass_changed_at INTEGER,                          -- 改密码的时间：早于它签发的令牌作废
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS apps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'enabled',
  maintenance_msg TEXT NOT NULL DEFAULT '',
  latest_version TEXT NOT NULL DEFAULT '1.0.0',
  min_version TEXT NOT NULL DEFAULT '',
  force_update INTEGER NOT NULL DEFAULT 0,
  update_url TEXT NOT NULL DEFAULT '',
  update_notes TEXT NOT NULL DEFAULT '',
  update_md5 TEXT NOT NULL DEFAULT '',
  heartbeat_interval INTEGER NOT NULL DEFAULT 30,
  allow_multi_login INTEGER NOT NULL DEFAULT 0,
  max_unbinds INTEGER NOT NULL DEFAULT 3,
  unbind_deduct_hours REAL NOT NULL DEFAULT 0,
  trial_enabled INTEGER NOT NULL DEFAULT 0,
  trial_seconds INTEGER NOT NULL DEFAULT 86400,
  frozen_at INTEGER,                                -- 应用冻结时间
  vars_version INTEGER NOT NULL DEFAULT 1,
  integrity_mode TEXT NOT NULL DEFAULT 'off',       -- 程序指纹校验：off | log | enforce
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS card_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES apps(app_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  duration_seconds INTEGER,                         -- NULL = 永久
  price INTEGER NOT NULL DEFAULT 0,                 -- 分
  agent_allowed INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  max_devices INTEGER NOT NULL DEFAULT 1,
  prefix TEXT NOT NULL DEFAULT '',                  -- 卡号前缀（制卡时自动带上）
  free_unbinds INTEGER NOT NULL DEFAULT 0,          -- 周期免费解绑：每 free_unbind_period_days 天送这么多次（不计次、不扣时）
  free_unbind_period_days INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0,                -- 点数；0 = 不计点（计时卡）
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_card_types_app ON card_types(app_id);

CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  nickname TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'enabled',           -- enabled | frozen | deleted
  parent_id INTEGER REFERENCES agents(id) ON DELETE RESTRICT,
  path TEXT NOT NULL DEFAULT '',                    -- 物化路径 "/1/5/"
  level INTEGER NOT NULL DEFAULT 1,
  balance INTEGER NOT NULL DEFAULT 0,               -- 分
  max_sub_agents INTEGER NOT NULL DEFAULT 0,
  expire_at INTEGER,
  note TEXT NOT NULL DEFAULT '',
  caps TEXT NOT NULL DEFAULT '',                    -- 能力开关 JSON 数组（空串 = 迁移前数据，视为全部）
  last_login_at INTEGER,
  last_ip TEXT,
  frozen_op TEXT,                                   -- 冻结来源：'admin' | 'agent:<id>'
  pass_changed_at INTEGER,                          -- 改密码的时间：早于它签发的令牌作废
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agents_parent ON agents(parent_id);
CREATE INDEX IF NOT EXISTS idx_agents_path ON agents(path);

CREATE TABLE IF NOT EXISTS agent_card_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  card_type_id INTEGER NOT NULL REFERENCES card_types(id) ON DELETE CASCADE,
  price INTEGER,                                    -- 上级给该代理定的单价（分），NULL = 卡种基础价
  UNIQUE(agent_id, card_type_id)
);

CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES apps(app_id) ON DELETE CASCADE,
  card_key TEXT NOT NULL UNIQUE,
  card_type TEXT NOT NULL,                          -- 卡种名称快照
  card_type_id INTEGER REFERENCES card_types(id) ON DELETE SET NULL,
  duration_seconds INTEGER,
  status TEXT NOT NULL DEFAULT 'unused',            -- unused | active | banned
  activated_at INTEGER,
  expire_at INTEGER,
  unbind_count INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  batch_id TEXT NOT NULL DEFAULT '',
  last_login_at INTEGER,
  last_ip TEXT,
  login_count INTEGER NOT NULL DEFAULT 0,
  owner_agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  cost INTEGER NOT NULL DEFAULT 0,
  max_devices INTEGER NOT NULL DEFAULT 1,
  frozen_by TEXT,                                   -- NULL | card | app
  frozen_at INTEGER,
  frozen_remaining_ms INTEGER,                      -- 冻结时剩余时长（永久 / 未激活为 NULL）
  ban_until INTEGER,                                -- 有期限封禁到期时间（NULL = 永久 / 未封禁）
  extra_unbinds INTEGER NOT NULL DEFAULT 0,         -- 单卡追加的解绑次数（叠加在应用上限之上，可为负）
  period_idx INTEGER,                               -- 周期免费解绑：当前周期的序号
  period_free_used INTEGER NOT NULL DEFAULT 0,      -- 本周期已用的免费解绑次数
  banned_by TEXT,                                   -- 封禁来源：'admin' | 'agent:<id>' | 'client'
  frozen_op TEXT,                                   -- 冻结来源：'admin' | 'agent:<id>' | 'app'
  ban_reason TEXT,                                  -- 封禁原因
  ban_freeze INTEGER NOT NULL DEFAULT 0,            -- 封禁时勾了「解封补时间」：封禁同时冻结，解封自动解冻
  points INTEGER,                                   -- 剩余点数；NULL = 不计点的卡
  points_total INTEGER,                             -- 累计发放的点数
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS card_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  hwid TEXT NOT NULL,
  bound_at INTEGER NOT NULL,
  last_login_at INTEGER,
  last_ip TEXT,
  login_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE(card_id, hwid)
);
CREATE INDEX IF NOT EXISTS idx_card_devices_hwid ON card_devices(hwid);

CREATE TABLE IF NOT EXISTS trials (                 -- 试用按机器码记录，不生成试用卡
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES apps(app_id) ON DELETE CASCADE,
  hwid TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expire_at INTEGER NOT NULL,
  last_login_at INTEGER,
  last_ip TEXT,
  login_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE(app_id, hwid)
);
CREATE INDEX IF NOT EXISTS idx_cards_app ON cards(app_id);
CREATE INDEX IF NOT EXISTS idx_cards_batch ON cards(batch_id);
CREATE INDEX IF NOT EXISTS idx_cards_status ON cards(status);

CREATE TABLE IF NOT EXISTS variables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES apps(app_id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '',
  start_at INTEGER,                                 -- 定时生效时间（NULL = 立即）
  trial_visible INTEGER NOT NULL DEFAULT 0,         -- 是否发给试用会话
  remark TEXT NOT NULL DEFAULT '',
  UNIQUE(app_id, key)
);

CREATE TABLE IF NOT EXISTS cloud_functions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES apps(app_id) ON DELETE CASCADE,
  name TEXT NOT NULL,                               -- 客户端按此名字调用
  code TEXT NOT NULL DEFAULT '',                    -- JS，须定义 main(params, ctx)
  enabled INTEGER NOT NULL DEFAULT 1,
  timeout_ms INTEGER NOT NULL DEFAULT 1000,
  remark TEXT NOT NULL DEFAULT '',
  call_count INTEGER NOT NULL DEFAULT 0,
  last_called_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  daily_limit INTEGER NOT NULL DEFAULT 0,           -- 每张卡每天最多调用次数；0 = 不限
  cost INTEGER NOT NULL DEFAULT 0,                  -- 每次调用扣的点数；0 = 不扣
  updated_at INTEGER NOT NULL,
  UNIQUE(app_id, name)
);

CREATE TABLE IF NOT EXISTS resources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES apps(app_id) ON DELETE CASCADE,
  name TEXT NOT NULL,                               -- 客户端按此名字取
  filename TEXT NOT NULL DEFAULT '',                -- 上传时的原文件名
  size INTEGER NOT NULL DEFAULT 0,
  md5 TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  enabled INTEGER NOT NULL DEFAULT 1,
  remark TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  blob_sha256 TEXT NOT NULL DEFAULT '',             -- 内容文件的 SHA-256（<数据目录>/resources/<哈希>）
  updated_at INTEGER NOT NULL,
  UNIQUE(app_id, name)
);

CREATE TABLE IF NOT EXISTS app_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES apps(app_id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  min_version TEXT NOT NULL DEFAULT '',
  force_update INTEGER NOT NULL DEFAULT 0,
  update_url TEXT NOT NULL DEFAULT '',
  update_notes TEXT NOT NULL DEFAULT '',
  update_md5 TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS ip_geo (
  ip TEXT PRIMARY KEY,
  location TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'info',                -- info | warning | popup
  enabled INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  start_at INTEGER,
  end_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES apps(app_id) ON DELETE CASCADE,
  card_key TEXT,                                    -- 试用留言为 NULL
  hwid TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',                 -- 用户留的联系方式
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',           -- pending | replied | closed
  reply TEXT,
  replied_at INTEGER,
  replied_by TEXT,
  from_admin INTEGER NOT NULL DEFAULT 0,            -- 1 = 后台主动发给用户的消息
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_app ON messages(app_id, status, id);
CREATE INDEX IF NOT EXISTS idx_messages_card ON messages(app_id, card_key, id);

CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES apps(app_id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'info',                -- info | warning | popup
  enabled INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  start_at INTEGER,
  end_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS blacklist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT REFERENCES apps(app_id) ON DELETE CASCADE,  -- NULL = 全局
  type TEXT NOT NULL,                               -- ip | hwid
  value TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  expire_at INTEGER,
  list TEXT NOT NULL DEFAULT 'black',               -- 'black' 黑名单 | 'white' 白名单
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_blacklist_value ON blacklist(type, value);

CREATE TABLE IF NOT EXISTS balance_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  type TEXT NOT NULL,                               -- recharge | adjust | make_cards | transfer_in | transfer_out | refund
  amount INTEGER NOT NULL,
  balance_before INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  operator_type TEXT NOT NULL,                      -- admin | agent | system
  operator_id INTEGER,
  operator_name TEXT NOT NULL DEFAULT '',
  ref TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_balance_logs_agent ON balance_logs(agent_id);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT,
  card_key TEXT,
  action TEXT NOT NULL,
  ip TEXT,
  detail TEXT,
  operator_type TEXT NOT NULL DEFAULT 'client',     -- admin | agent | client | system
  operator_id INTEGER,
  operator_name TEXT NOT NULL DEFAULT '',
  target_agent_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_logs_created ON logs(created_at);
CREATE INDEX IF NOT EXISTS idx_logs_card ON logs(card_key);

-- 程序指纹：登记过的发布文件的 SHA-256
CREATE TABLE IF NOT EXISTS app_fingerprints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES apps(app_id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  remark TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(app_id, sha256)
);

-- 卡密数据：每张卡自己的一组键值；删卡时一起删
CREATE TABLE IF NOT EXISTS card_data (
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '',
  locked INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (card_id, key)
) WITHOUT ROWID;

-- 云函数按卡每日限量的计数：subject = 卡密（试用会话为 trial-ip:<IP>），day 是服务器本地日期的序号
CREATE TABLE IF NOT EXISTS function_calls (
  function_id INTEGER NOT NULL REFERENCES cloud_functions(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  day INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (function_id, subject, day)
) WITHOUT ROWID;

-- 正常关机时保存的在线会话，下次启动恢复（session-store.ts）
CREATE TABLE IF NOT EXISTS saved_sessions (
  id TEXT PRIMARY KEY,
  saved_at INTEGER NOT NULL,
  data TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cards_owner ON cards(owner_agent_id);
CREATE INDEX IF NOT EXISTS idx_logs_operator ON logs(operator_type, operator_id);
CREATE INDEX IF NOT EXISTS idx_logs_target_agent ON logs(target_agent_id);
`);
}
