/**
 * 卡密的列表查询、导出、统计、单卡日志，以及试用记录的列表与重置。
 * 这里只读数据（重置试用除外），登录 / 心跳 / 封禁 / 冻结这些会改卡状态的逻辑在 cards.ts。
 */
import {
  run,
  one,
  all,
  count,
  addLog,
  getApp,
  getCardType,
  isBlacklisted,
  getDevices,
  likeArg,
  type AppRow,
  type CardRow,
  type TrialRow,
  type Operator,
} from '../db.js';
import { ApiError, E } from '../errors.js';
import { effectiveMaxUnbinds } from './card-state.js';
import { kickTrial, hasTrialSession } from '../session.js';

export interface CardQuery {
  app_id?: string;
  card_type_id?: number;
  status?: string;
  q?: string;
  batch_id?: string;
  owner_agent_id?: number | null;
  from?: number;
  to?: number;
  time_field?: 'created' | 'activated';
  /** 排除已封禁的卡（销量查询用） */
  exclude_banned?: boolean;
  /** 排序字段（见 CARD_SORT_COLUMNS）与方向，缺省 id desc */
  sort?: string;
  order?: 'asc' | 'desc';
  /** 只看这些卡号（粘贴卡密列表查询），最多 1000 个 */
  keys?: string[];
  extraWhere?: string;
  extraArgs?: unknown[];
}

const MAX_QUERY_KEYS = 1000;

/** 把粘贴的文本拆成卡号列表：按换行 / 逗号 / 空白分隔，去首尾空白、转大写、去重 */
export function parseKeyList(text: string, max = MAX_QUERY_KEYS): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/[\s,;，；]+/)) {
    const k = raw.trim().toUpperCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
    if (out.length >= max) break;
  }
  return out;
}

/** 卡密列表可排序的字段 → SQL 列 */
const CARD_SORT_COLUMNS: Record<string, string> = {
  id: 'c.id',
  created_at: 'c.created_at',
  activated_at: 'c.activated_at',
  expire_at: 'c.expire_at',
  last_login_at: 'c.last_login_at',
  login_count: 'c.login_count',
  unbind_count: 'c.unbind_count',
  status: 'c.status',
  card_type: 'c.card_type',
  cost: 'c.cost',
  card_key: 'c.card_key',
};

function cardOrderBy(q: CardQuery): string {
  const col = CARD_SORT_COLUMNS[q.sort ?? 'id'];
  if (!col) throw new ApiError(E.BAD_REQUEST, `不支持的排序字段 ${q.sort}`);
  const asc = q.order === 'asc';
  // 升序时空值（永久 / 未激活 / 未登录）排到最后；同值按 id 倒序
  return `${asc ? `(${col} IS NULL), ` : ''}${col} ${asc ? 'ASC' : 'DESC'}, c.id DESC`;
}

/** 列表 / 导出能按哪些状态筛 */
const CARD_STATUS_FILTERS = ['unused', 'activated', 'expired', 'banned', 'frozen'] as const;

/** 解析查询参数（管理员与代理共用） */
export function parseCardQuery(q: Record<string, string | undefined>): CardQuery {
  const num = (v?: string) => {
    const n = v ? parseInt(v, 10) : NaN;
    return Number.isFinite(n) ? n : undefined;
  };
  // 不认识的状态要报错：当成「没给」的话返回的是全部卡密，调用方以为筛过了，接着拿这批卡去导出或批量操作
  if (q.status && !(CARD_STATUS_FILTERS as readonly string[]).includes(q.status)) {
    throw new ApiError(E.BAD_REQUEST, `status 只能是 ${CARD_STATUS_FILTERS.join(' / ')}`);
  }
  return {
    app_id: q.app_id || undefined,
    card_type_id: num(q.card_type_id),
    status: q.status || undefined,
    q: q.q || undefined,
    batch_id: q.batch_id || undefined,
    from: num(q.from),
    to: num(q.to),
    time_field: q.time_field === 'activated' ? 'activated' : 'created',
    exclude_banned: q.exclude_banned === '1' || q.exclude_banned === 'true',
    sort: q.sort || undefined,
    order: q.order === 'asc' ? 'asc' : 'desc',
    keys: q.keys ? parseKeyList(q.keys) : undefined,
  };
}

function buildCardWhere(q: CardQuery): { sql: string; args: unknown[] } {
  const where: string[] = [];
  const args: unknown[] = [];
  const now = Date.now();
  if (q.app_id) {
    where.push('c.app_id = ?');
    args.push(q.app_id);
  }
  if (q.card_type_id !== undefined) {
    where.push('c.card_type_id = ?');
    args.push(q.card_type_id);
  }
  if (q.batch_id) {
    where.push('c.batch_id = ?');
    args.push(q.batch_id);
  }
  if (q.keys) {
    const ks = q.keys.slice(0, MAX_QUERY_KEYS);
    if (ks.length === 0) where.push('0');
    else {
      where.push(`c.card_key IN (${ks.map(() => '?').join(',')})`);
      args.push(...ks);
    }
  }
  if (q.q) {
    where.push(
      `(c.card_key LIKE ? ESCAPE '\\' OR c.note LIKE ? ESCAPE '\\' OR c.last_ip LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM card_devices d WHERE d.card_id = c.id AND (d.hwid LIKE ? ESCAPE '\\' OR d.last_ip LIKE ? ESCAPE '\\')))`,
    );
    const like = `%${q.q.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
    args.push(like, like, like, like, like);
  }
  if (q.owner_agent_id !== undefined) {
    if (q.owner_agent_id === -1) where.push('c.owner_agent_id IS NULL');
    else if (q.owner_agent_id !== null) {
      where.push('c.owner_agent_id = ?');
      args.push(q.owner_agent_id);
    }
  }
  const tf = q.time_field === 'activated' ? 'c.activated_at' : 'c.created_at';
  if (q.from !== undefined) {
    where.push(`${tf} >= ?`);
    args.push(q.from);
  }
  if (q.to !== undefined) {
    where.push(`${tf} <= ?`);
    args.push(q.to);
  }
  if (q.time_field === 'activated' && (q.from !== undefined || q.to !== undefined))
    where.push('c.activated_at IS NOT NULL');
  if (q.exclude_banned) where.push(`c.status != 'banned'`);
  switch (q.status) {
    case 'unused':
      where.push(`c.status='unused'`);
      break;
    // 已激活 = 激活过的卡（含已到期 / 冻结 / 已封），与列表的 activated 计数一致
    case 'activated':
      where.push('c.activated_at IS NOT NULL');
      break;
    case 'expired':
      where.push(
        `c.status='active' AND ((c.frozen_by IS NULL AND c.expire_at IS NOT NULL AND c.expire_at <= ?) OR (c.frozen_by IS NOT NULL AND c.frozen_remaining_ms IS NOT NULL AND c.frozen_remaining_ms <= 0))`,
      );
      args.push(now);
      break;
    case 'banned':
      where.push(`c.status='banned'`);
      break;
    case 'frozen':
      where.push(`c.frozen_by IS NOT NULL`);
      break;
  }
  if (q.extraWhere) {
    where.push(q.extraWhere);
    args.push(...(q.extraArgs ?? []));
  }
  return { sql: where.length ? ' WHERE ' + where.join(' AND ') : '', args };
}

/** 卡密列表查询（管理员与代理共用），extraWhere 用于归属限制；返回 total 与 activated 计数 */
export function queryCards(q: CardQuery & { page: number; page_size: number }) {
  const { sql, args } = buildCardWhere(q);
  const orderBy = cardOrderBy(q);
  const total = one<{ c: number }>(`SELECT COUNT(*) AS c FROM cards c${sql}`, ...args)?.c ?? 0;
  const activated =
    one<{ c: number }>(
      `SELECT COUNT(*) AS c FROM cards c${sql}${sql ? ' AND' : ' WHERE'} c.activated_at IS NOT NULL`,
      ...args,
    )?.c ?? 0;
  const rows = all<CardRow & { owner_agent_name: string | null }>(
    `SELECT c.*, a.username AS owner_agent_name FROM cards c LEFT JOIN agents a ON a.id = c.owner_agent_id${sql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
    ...args,
    q.page_size,
    (q.page - 1) * q.page_size,
  );
  const apps = new Map<string, AppRow | undefined>();
  const appOf = (id: string) => {
    if (!apps.has(id)) apps.set(id, getApp(id));
    return apps.get(id);
  };
  const items = rows.map((r) => {
    const devices = getDevices(r.id).map(({ hwid, bound_at, last_login_at, last_ip, login_count }) => ({
      hwid,
      bound_at,
      last_login_at,
      last_ip,
      login_count,
    }));
    const app = appOf(r.app_id);
    // 有效解绑上限（-1 = 不限）
    return {
      ...r,
      device_count: devices.length,
      devices,
      max_unbinds: app ? effectiveMaxUnbinds(app.max_unbinds, r.extra_unbinds) : -1,
    };
  });
  return { total, activated, page: q.page, page_size: q.page_size, items };
}

/** 按同样的筛选导出卡号（不分页） */
export function exportCardKeys(q: CardQuery): string[] {
  const { sql, args } = buildCardWhere(q);
  return all<{ card_key: string }>(`SELECT c.card_key FROM cards c${sql} ORDER BY c.id`, ...args).map(
    (r) => r.card_key,
  );
}

export function cardStats(where = '', args: unknown[] = []) {
  const now = Date.now();
  return one<Record<string, number>>(
    `SELECT COUNT(*) AS total,
       COALESCE(SUM(status='unused'),0) AS unused,
       COALESCE(SUM(activated_at IS NOT NULL),0) AS activated,
       COALESCE(SUM(status='active' AND frozen_by IS NULL AND (expire_at IS NULL OR expire_at > ?)),0) AS active,
       COALESCE(SUM(status='active' AND ((frozen_by IS NULL AND expire_at IS NOT NULL AND expire_at <= ?) OR (frozen_by IS NOT NULL AND frozen_remaining_ms IS NOT NULL AND frozen_remaining_ms <= 0))),0) AS expired,
       COALESCE(SUM(status='banned'),0) AS banned,
       COALESCE(SUM(frozen_by IS NOT NULL),0) AS frozen
     FROM cards${where ? ' WHERE ' + where : ''}`,
    now,
    now,
    ...args,
  )!;
}

/** 单卡操作记录：客户端 + 后台对这张卡的所有日志 */
export function cardLogs(cardKey: string, page: number, pageSize: number) {
  const total = count('SELECT COUNT(*) AS c FROM logs WHERE card_key = ?', cardKey);
  const items = all<Record<string, unknown>>(
    'SELECT * FROM logs WHERE card_key = ? ORDER BY id DESC LIMIT ? OFFSET ?',
    cardKey,
    pageSize,
    (page - 1) * pageSize,
  );
  return { total, page, page_size: pageSize, items };
}

// ---------------------------------------------------------------- 试用记录（按机器码）

export type TrialStatus = 'trialing' | 'expired' | 'blacklisted';

export interface TrialRecord {
  id: number;
  app_id: string;
  hwid: string;
  created_at: number;
  expire_at: number;
  status: TrialStatus;
  last_login_at: number | null;
  last_ip: string | null;
  login_count: number;
  online: boolean;
}

// 与 isBlacklisted 同一套规则：有生效的白名单条目就不算拉黑（不分黑白名单的话，筛选结果和每行显示的状态对不上）
const BL_MATCH = `b.type = 'hwid' AND b.value = t.hwid AND (b.app_id IS NULL OR b.app_id = t.app_id) AND (b.expire_at IS NULL OR b.expire_at > ?)`;
const BL_SQL = `(EXISTS (SELECT 1 FROM blacklist b WHERE b.list = 'black' AND ${BL_MATCH}) AND NOT EXISTS (SELECT 1 FROM blacklist b WHERE b.list = 'white' AND ${BL_MATCH}))`;

/** 某应用的试用记录：每台机器一条，带到期与最近登录 */
export function listTrials(appId: string, q: { q?: string; status?: string; page: number; page_size: number }) {
  const now = Date.now();
  const where: string[] = ['t.app_id = ?'];
  const args: unknown[] = [appId];
  if (q.q) {
    where.push(`t.hwid LIKE ? ESCAPE '\\'`);
    args.push(likeArg(q.q));
  }
  switch (q.status) {
    case 'blacklisted':
      where.push(BL_SQL);
      args.push(now, now);
      break;
    case 'expired':
      where.push(`NOT ${BL_SQL} AND t.expire_at <= ?`);
      args.push(now, now, now);
      break;
    case 'trialing':
      where.push(`NOT ${BL_SQL} AND t.expire_at > ?`);
      args.push(now, now, now);
      break;
  }
  const sql = ' FROM trials t WHERE ' + where.join(' AND ');
  const total = one<{ c: number }>(`SELECT COUNT(*) AS c${sql}`, ...args)?.c ?? 0;
  const rows = all<TrialRow>(
    `SELECT t.*${sql} ORDER BY t.id DESC LIMIT ? OFFSET ?`,
    ...args,
    q.page_size,
    (q.page - 1) * q.page_size,
  );
  const items: TrialRecord[] = rows.map((t) => ({
    id: t.id,
    app_id: t.app_id,
    hwid: t.hwid,
    created_at: t.created_at,
    expire_at: t.expire_at,
    status: isBlacklisted(t.app_id, 'hwid', t.hwid) ? 'blacklisted' : t.expire_at <= now ? 'expired' : 'trialing',
    last_login_at: t.last_login_at,
    last_ip: t.last_ip,
    login_count: t.login_count,
    online: hasTrialSession(t.app_id, t.hwid),
  }));
  return { total, page: q.page, page_size: q.page_size, items };
}

/** 重置试用：删掉记录让该机器可再次试用；正在试用的会话被踢下线 */
export function resetTrial(trialId: number, operator: Operator, ip: string): { hwid: string; kicked: number } {
  const t = one<TrialRow>('SELECT * FROM trials WHERE id = ?', trialId);
  if (!t) throw new ApiError(E.BAD_REQUEST, '试用记录不存在');
  run('DELETE FROM trials WHERE id = ?', t.id);
  const kicked = kickTrial(t.app_id, t.hwid, E.TRIAL_ENDED);
  addLog('admin_trial_reset', { appId: t.app_id, ip, operator, detail: { hwid: t.hwid, kicked } });
  return { hwid: t.hwid, kicked };
}

export { getCardType };
