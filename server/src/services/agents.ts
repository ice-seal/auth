/**
 * 代理业务：余额、制卡扣费、转账、权限、归属过滤
 */
import {
  run,
  one,
  all,
  count,
  transaction,
  addLog,
  getAgent,
  getApp,
  getCardType,
  hashPassword,
  parseCaps,
  ALL_CAPS,
  type AgentCap,
  type AgentRow,
  type AgentCardTypeRow,
  type CardTypeRow,
  type Operator,
  type CardRow,
} from '../db.js';
import { ApiError, E } from '../errors.js';
import { generateCards, cardStats } from './cards.js';
import { config } from '../config.js';
import { clientDay } from '../day.js';

const MAX_AGENT_LEVEL = config.maxAgentLevel;

// ---------- 查询 ----------

export function agentPublic(a: AgentRow) {
  const parent = a.parent_id ? getAgent(a.parent_id) : undefined;
  const now = Date.now();
  return {
    id: a.id,
    username: a.username,
    nickname: a.nickname,
    status: a.status,
    parent_id: a.parent_id,
    parent_name: parent?.username ?? null,
    path: a.path,
    level: a.level,
    balance: a.balance,
    max_sub_agents: a.max_sub_agents,
    caps: parseCaps(a.caps),
    sub_count: count(`SELECT COUNT(*) AS c FROM agents WHERE parent_id = ? AND status != 'deleted'`, a.id),
    expire_at: a.expire_at,
    note: a.note,
    created_at: a.created_at,
    last_login_at: a.last_login_at,
    last_ip: a.last_ip,
    cards_total: count('SELECT COUNT(*) AS c FROM cards WHERE owner_agent_id = ?', a.id),
    activations_30d: count(
      `SELECT COUNT(*) AS c FROM cards WHERE owner_agent_id = ? AND activated_at IS NOT NULL AND activated_at >= ?`,
      a.id,
      now - 30 * 86400_000,
    ),
  };
}

/** 代理树。root 为 null 时返回全部代理（管理端）；否则返回 root 的全部下级（不含 root 自身） */
export function agentTree(root: AgentRow | null) {
  const rows = (
    root
      ? all<AgentRow>(
          `SELECT * FROM agents WHERE path LIKE ? AND id != ? AND status != 'deleted' ORDER BY level, id`,
          `${root.path}%`,
          root.id,
        )
      : all<AgentRow>(`SELECT * FROM agents WHERE status != 'deleted' ORDER BY level, id`)
  ).map((a) => ({ ...agentPublic(a), children: [] as unknown[] }));
  type Node = (typeof rows)[number];
  const byId = new Map<number, Node>(rows.map((r) => [r.id, r]));
  const roots: Node[] = [];
  for (const r of rows) {
    const p = r.parent_id ? byId.get(r.parent_id) : undefined;
    if (p) p.children.push(r);
    else roots.push(r);
  }
  return roots;
}

/** 代理列表可排序的字段 → SQL 表达式 */
const AGENT_SORT_COLUMNS: Record<string, string> = {
  id: 'id',
  username: 'username',
  balance: 'balance',
  level: 'level',
  expire_at: 'expire_at',
  last_login_at: 'last_login_at',
  created_at: 'created_at',
  cards_total: '(SELECT COUNT(*) FROM cards WHERE cards.owner_agent_id = agents.id)',
};

export function agentOrderBy(q: { sort?: string; order?: string }): string {
  const col = AGENT_SORT_COLUMNS[q.sort || 'id'];
  if (!col) throw new ApiError(E.BAD_REQUEST, `不支持的排序字段 ${q.sort}`);
  const asc = q.order === 'asc';
  return `${asc ? `(${col} IS NULL), ` : ''}${col} ${asc ? 'ASC' : 'DESC'}, id DESC`;
}

function hasCap(agent: AgentRow, cap: AgentCap): boolean {
  return parseCaps(agent.caps).includes(cap);
}

export function requireCap(agent: AgentRow, cap: AgentCap): void {
  if (!hasCap(agent, cap)) throw new ApiError(E.NO_CAP, undefined, undefined, 403);
}

/** 校验要授予的能力是子集 */
function validateCaps(caps: string[] | undefined, granter: AgentRow | null): AgentCap[] {
  const mine = granter ? parseCaps(granter.caps) : [...ALL_CAPS];
  if (caps === undefined) return mine;
  const out: AgentCap[] = [];
  for (const c of caps) {
    if (!(ALL_CAPS as readonly string[]).includes(c)) throw new ApiError(E.BAD_REQUEST, `未知能力 ${c}`);
    if (!mine.includes(c as AgentCap)) throw new ApiError(E.BAD_REQUEST, `不能授予超出上级范围的能力：${c}`);
    if (!out.includes(c as AgentCap)) out.push(c as AgentCap);
  }
  return out;
}

/** 子树（含自己）的 SQL 片段：owner_agent_id IN (...) */
export function subtreeWhere(agent: AgentRow, column = 'owner_agent_id'): { sql: string; args: unknown[] } {
  return { sql: `${column} IN (SELECT id FROM agents WHERE path LIKE ?)`, args: [agent.path + '%'] };
}

export function isInSubtree(root: AgentRow, agentId: number): boolean {
  const a = getAgent(agentId);
  return !!a && a.path.startsWith(root.path);
}

export function cardOwnedBySubtree(root: AgentRow, card: CardRow): boolean {
  return card.owner_agent_id !== null && isInSubtree(root, card.owner_agent_id);
}

// ---------- 授权与单价（合一） ----------

export interface PermRow {
  card_type_id: number;
  app_id: string;
  app_name: string;
  card_type_name: string;
  base_price: number;
  price: number | null;
}
export interface PermInput {
  card_type_id: number;
  price: number | null;
}

/** 代理可制的卡种与单价 */
export function getPerms(agentId: number): PermRow[] {
  return all<PermRow>(
    `SELECT p.card_type_id, ct.app_id, ap.name AS app_name, ct.name AS card_type_name, ct.price AS base_price, p.price
     FROM agent_card_types p JOIN card_types ct ON ct.id = p.card_type_id JOIN apps ap ON ap.app_id = ct.app_id
     WHERE p.agent_id = ? ORDER BY ct.app_id, ct.sort, ct.id`,
    agentId,
  );
}

/** 代理对某卡种的单价；无权限返回 null */
function agentPrice(agent: AgentRow, ct: CardTypeRow): number | null {
  if (!ct.agent_allowed || !ct.enabled) return null;
  const row = one<AgentCardTypeRow>(
    'SELECT * FROM agent_card_types WHERE agent_id = ? AND card_type_id = ?',
    agent.id,
    ct.id,
  );
  if (!row) return null;
  return effectivePrice(agent, ct, row.price);
}

/**
 * 有效单价 = 自己的单价（null = 卡种基础价）与所有上级单价取最大。
 * 「下级单价不低于上级」只在写入时校验不够：上级后来涨价（或基础价上调）会让下级比上级便宜，所以按链路实时取最大。
 */
function effectivePrice(agent: AgentRow, ct: CardTypeRow, own: number | null): number {
  let price = own ?? ct.price;
  const ids = agent.path
    .split('/')
    .filter(Boolean)
    .map(Number)
    .filter((id) => id !== agent.id);
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    for (const r of all<{ price: number | null }>(
      `SELECT price FROM agent_card_types WHERE card_type_id = ? AND agent_id IN (${ph})`,
      ct.id,
      ...ids,
    )) {
      price = Math.max(price, r.price ?? ct.price);
    }
  }
  return price;
}

/** 代理可制卡的应用与卡种（按应用分组） */
export function agentApps(agent: AgentRow) {
  const rows = all<CardTypeRow & { agent_price: number | null }>(
    `SELECT ct.*, p.price AS agent_price FROM agent_card_types p JOIN card_types ct ON ct.id = p.card_type_id
     WHERE p.agent_id = ? AND ct.enabled = 1 AND ct.agent_allowed = 1 ORDER BY ct.app_id, ct.sort, ct.id`,
    agent.id,
  );
  const out: {
    app_id: string;
    name: string;
    card_types: {
      id: number;
      name: string;
      duration_seconds: number | null;
      price: number;
      base_price: number;
      prefix: string;
      points: number;
    }[];
  }[] = [];
  for (const ct of rows) {
    const app = getApp(ct.app_id);
    if (!app || app.status === 'disabled') continue;
    let entry = out.find((o) => o.app_id === ct.app_id);
    if (!entry) {
      entry = { app_id: app.app_id, name: app.name, card_types: [] };
      out.push(entry);
    }
    entry.card_types.push({
      id: ct.id,
      name: ct.name,
      duration_seconds: ct.duration_seconds,
      price: effectivePrice(agent, ct, ct.agent_price),
      base_price: ct.price,
      prefix: ct.prefix,
      points: ct.points,
    });
  }
  return out;
}

/**
 * 设置授权与单价（全量替换）。
 * granter 为上级代理时：只能授予自己拥有的卡种，且给下级的单价不能低于自己的单价（否则下级可以 0 元无限制卡，余额配额失效）。
 * 收回的卡种同时从整棵子树收回（上级没有的权限下级也不能有）。
 */
export function setPerms(target: AgentRow, perms: PermInput[], granter: AgentRow | null): void {
  if (target.status === 'deleted') throw new ApiError(E.BAD_REQUEST, '代理已删除');
  const seen = new Set<number>();
  for (const p of perms) {
    if (seen.has(p.card_type_id)) throw new ApiError(E.BAD_REQUEST, `重复的卡种 ${p.card_type_id}`);
    seen.add(p.card_type_id);
    const ct = getCardType(p.card_type_id);
    if (!ct) throw new ApiError(E.BAD_REQUEST, `卡种不存在: ${p.card_type_id}`);
    if (p.price !== null && (!Number.isInteger(p.price) || p.price < 0))
      throw new ApiError(E.BAD_REQUEST, '单价必须为非负整数');
    if (granter) {
      const mine = one<{ price: number | null }>(
        'SELECT price FROM agent_card_types WHERE agent_id = ? AND card_type_id = ?',
        granter.id,
        ct.id,
      );
      if (!mine) throw new ApiError(E.NO_PERMISSION_CARD_TYPE, `您没有卡种 ${ct.name} 的制卡权限`);
      const myPrice = effectivePrice(granter, ct, mine.price);
      const subPrice = p.price ?? ct.price;
      if (subPrice < myPrice)
        throw new ApiError(
          E.BAD_REQUEST,
          `卡种 ${ct.name} 给下级的单价不能低于您自己的单价 ${(myPrice / 100).toFixed(2)} 元`,
        );
    }
  }
  transaction(() => {
    run('DELETE FROM agent_card_types WHERE agent_id = ?', target.id);
    for (const p of perms)
      run(
        'INSERT INTO agent_card_types (agent_id, card_type_id, price) VALUES (?,?,?)',
        target.id,
        p.card_type_id,
        p.price,
      );
    // 子树收回：下级不能保留目标代理已没有的卡种
    // 一个卡种都不留时要把子树的授权全部删掉，不能拼成 NOT IN (NULL)：这个条件对每一行都是 NULL，
    // 一行也删不掉——上级的授权被收光了，下级照样能按自己的单价制卡
    const keep = perms.map((p) => p.card_type_id);
    const notKept = keep.length ? ` AND card_type_id NOT IN (${keep.map(() => '?').join(',')})` : '';
    run(
      `DELETE FROM agent_card_types WHERE agent_id IN (SELECT id FROM agents WHERE path LIKE ? AND id != ?)${notKept}`,
      `${target.path}%`,
      target.id,
      ...keep,
    );
  });
}

// ---------- 创建 / 修改 ----------

export interface CreateAgentInput {
  username: string;
  password: string;
  nickname: string;
  parent: AgentRow | null;
  max_sub_agents: number;
  expire_at: number | null;
  note: string;
  /** 创建时从上级余额转入的初始余额（分），仅代理创建下级时使用 */
  initial_balance?: number;
  /** 能力开关；缺省 = 上级的能力（管理员创建时 = 全部） */
  caps?: string[];
  /** 建号时直接设置授权与单价（规则同 setPerms；代理创建时 granter = 上级） */
  perms?: PermInput[];
}

export function createAgent(input: CreateAgentInput, operator: Operator, ip?: string): AgentRow {
  if (one('SELECT id FROM agents WHERE username = ?', input.username))
    throw new ApiError(E.BAD_REQUEST, '代理用户名已存在');
  const parent = input.parent;
  if (parent) {
    if (parent.status !== 'enabled') throw new ApiError(E.BAD_REQUEST, '上级代理已冻结或已删除，不能新建下级');
    if (parent.level >= MAX_AGENT_LEVEL) throw new ApiError(E.AGENT_LEVEL_LIMIT);
    // 下级到期不能晚于上级
    if (parent.expire_at !== null && (input.expire_at === null || input.expire_at > parent.expire_at))
      input.expire_at = parent.expire_at;
    const subs = count(`SELECT COUNT(*) AS c FROM agents WHERE parent_id = ? AND status != 'deleted'`, parent.id);
    if (subs >= parent.max_sub_agents) throw new ApiError(E.SUB_AGENT_LIMIT);
    if (operator.type === 'agent' && input.initial_balance && getAgent(parent.id)!.balance < input.initial_balance)
      throw new ApiError(E.INSUFFICIENT_BALANCE, '余额不足以转入初始余额');
    // 代理建下级时，下级的「可发展下级数」不能超过自己的（和到期时间、能力一样以上级为界）。
    // 否则名额只有 1 个的代理建一个名额 10000 的下级，再用这个下级的账号无限建号，管理员给的名额形同虚设
    if (operator.type === 'agent') input.max_sub_agents = Math.min(input.max_sub_agents, parent.max_sub_agents);
  }
  const level = parent ? parent.level + 1 : 1;
  const caps = validateCaps(input.caps, parent);
  const id = transaction(() => {
    const r = run(
      `INSERT INTO agents (username, pass_hash, nickname, parent_id, path, level, max_sub_agents, expire_at, note, caps, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      input.username,
      hashPassword(input.password),
      input.nickname,
      parent?.id ?? null,
      '',
      level,
      input.max_sub_agents,
      input.expire_at,
      input.note,
      JSON.stringify(caps),
      Date.now(),
    );
    const newId = Number(r.lastInsertRowid);
    run('UPDATE agents SET path = ? WHERE id = ?', `${parent ? parent.path : '/'}${newId}/`, newId);
    return newId;
  });
  addLog('agent_create', {
    ip,
    operator,
    targetAgentId: id,
    detail: {
      username: input.username,
      parent_id: parent?.id ?? null,
      initial_balance: input.initial_balance ?? 0,
      perms: input.perms?.length ?? 0,
    },
  });
  const created = getAgent(id)!;
  if (input.perms && input.perms.length) setPerms(created, input.perms, parent);
  if (input.initial_balance && input.initial_balance > 0) {
    // 只有代理建下级才从自己余额转入；管理员建号（无论有没有上级）都是平台初始充值
    if (parent && operator.type === 'agent')
      transferBalance(getAgent(parent.id)!, created, input.initial_balance, '初始余额', ip);
    else adminAdjustBalance(created, input.initial_balance, operator, '初始充值', ip);
  }
  return getAgent(id)!;
}

export interface UpdateAgentInput {
  nickname?: string;
  max_sub_agents?: number;
  expire_at?: number | null;
  note?: string;
  status?: 'enabled' | 'frozen';
  caps?: string[];
}

export function updateAgent(
  target: AgentRow,
  input: UpdateAgentInput,
  operator: Operator,
  granter: AgentRow | null,
  ip?: string,
): AgentRow {
  if (target.status === 'deleted') throw new ApiError(E.BAD_REQUEST, '代理已删除');
  const { caps, ...rest } = input;
  const next = {
    ...target,
    ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)),
  } as AgentRow;
  // 冻结 / 解冻来源：管理员冻结的代理，上级代理不能解冻
  let frozenOp = target.frozen_op;
  if (input.status === 'frozen') {
    // 管理员冻结一律记为管理员来源（对代理已冻结的代理再冻结一次即接管，上级不能再解冻 / 删除）；代理冻结只在状态变化时记录
    if (!granter) frozenOp = 'admin';
    else if (target.status !== 'frozen') frozenOp = `agent:${granter.id}`;
  } else if (input.status === 'enabled' && target.status === 'frozen') {
    if (granter && target.frozen_op === 'admin')
      throw new ApiError(E.BAD_REQUEST, '该代理由管理员冻结，只能由管理员解冻');
    frozenOp = null;
  }
  // 到期时间不能晚于上级、能力不能超出上级：上级代理改下级时以自己为界，管理员改有上级的代理时以其上级为界
  const bound = granter ?? (target.parent_id ? (getAgent(target.parent_id) ?? null) : null);
  if (bound && bound.expire_at !== null && (next.expire_at === null || next.expire_at > bound.expire_at))
    next.expire_at = bound.expire_at;
  if (granter)
    next.max_sub_agents = Math.min(next.max_sub_agents, Math.max(target.max_sub_agents, granter.max_sub_agents)); // 代理改下级时不能把名额抬到自己之上（管理员给过更高的保持不动）
  const newCaps = caps !== undefined ? validateCaps(caps, bound) : null;
  const capsJson = newCaps ? JSON.stringify(newCaps) : target.caps;
  transaction(() => {
    run(
      `UPDATE agents SET nickname=?, max_sub_agents=?, expire_at=?, note=?, status=?, frozen_op=?, caps=? WHERE id=?`,
      next.nickname,
      next.max_sub_agents,
      next.expire_at,
      next.note,
      next.status,
      frozenOp,
      capsJson,
      target.id,
    );
    if (newCaps) {
      // 子树收窄：下级不能保留目标代理已没有的能力
      for (const d of all<AgentRow>(
        'SELECT * FROM agents WHERE path LIKE ? AND id != ?',
        `${target.path}%`,
        target.id,
      )) {
        const cur = parseCaps(d.caps);
        const kept = cur.filter((c) => newCaps.includes(c));
        if (kept.length !== cur.length) run('UPDATE agents SET caps = ? WHERE id = ?', JSON.stringify(kept), d.id);
      }
    }
  });
  addLog('agent_update', { ip, operator, targetAgentId: target.id, detail: input });
  return getAgent(target.id)!;
}

export function resetAgentPassword(target: AgentRow, password: string, operator: Operator, ip?: string): void {
  if (target.status === 'deleted') throw new ApiError(E.BAD_REQUEST, '代理已删除');
  run(
    'UPDATE agents SET pass_hash = ?, pass_changed_at = ? WHERE id = ?',
    hashPassword(password),
    Date.now(),
    target.id,
  );
  addLog('agent_reset_password', { ip, operator, targetAgentId: target.id });
}

/** 软删除：要求已冻结、无未删除的下级、余额为 0 */
export function deleteAgent(target: AgentRow, operator: Operator, ip?: string): void {
  if (target.status === 'deleted') throw new ApiError(E.BAD_REQUEST, '代理已删除');
  if (target.status !== 'frozen') throw new ApiError(E.BAD_REQUEST, '请先冻结该代理再删除');
  if (count(`SELECT COUNT(*) AS c FROM agents WHERE parent_id = ? AND status != 'deleted'`, target.id) > 0)
    throw new ApiError(E.BAD_REQUEST, '该代理还有下级，不能删除');
  if (getAgent(target.id)!.balance !== 0) throw new ApiError(E.BAD_REQUEST, '余额不为 0，请先扣回或撤回余额');
  run(`UPDATE agents SET status = 'deleted' WHERE id = ?`, target.id);
  addLog('agent_delete', { ip, operator, targetAgentId: target.id, detail: { username: target.username } });
}

/** 回收某代理（不含下级）所有未使用的卡密，不退款 */
export function recycleUnusedCards(target: AgentRow, operator: Operator, ip?: string): number {
  const r = run(`DELETE FROM cards WHERE owner_agent_id = ? AND status = 'unused'`, target.id);
  const n = Number(r.changes);
  addLog('agent_recycle_cards', { ip, operator, targetAgentId: target.id, detail: { deleted: n } });
  return n;
}

// ---------- 余额 ----------

function writeBalanceLog(
  agentId: number,
  type: string,
  amount: number,
  before: number,
  after: number,
  operator: Operator,
  ref: string,
  note: string,
): void {
  run(
    `INSERT INTO balance_logs (agent_id, type, amount, balance_before, balance_after, operator_type, operator_id, operator_name, ref, note, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    agentId,
    type,
    amount,
    before,
    after,
    operator.type,
    operator.id ?? null,
    operator.name ?? '',
    ref,
    note,
    Date.now(),
  );
}

/** 管理员充值 / 扣回（amount 可负，余额不能为负） */
export function adminAdjustBalance(
  target: AgentRow,
  amount: number,
  operator: Operator,
  note = '',
  ip?: string,
): number {
  if (!Number.isInteger(amount) || amount === 0) throw new ApiError(E.BAD_REQUEST, '金额必须为非零整数');
  if (target.status === 'deleted') throw new ApiError(E.BAD_REQUEST, '代理已删除');
  return transaction(() => {
    const cur = getAgent(target.id)!;
    const after = cur.balance + amount;
    if (after < 0) throw new ApiError(E.BAD_REQUEST, `扣回后余额不能为负（当前余额 ${cur.balance}）`);
    run('UPDATE agents SET balance = ? WHERE id = ?', after, cur.id);
    writeBalanceLog(cur.id, amount > 0 ? 'recharge' : 'adjust', amount, cur.balance, after, operator, '', note);
    addLog('agent_balance', { ip, operator, targetAgentId: cur.id, detail: { amount, note, balance: after } });
    return after;
  });
}

/** 上级与直属下级之间转账：amount > 0 上级→下级，< 0 下级→上级（撤回） */
export function transferBalance(
  parent: AgentRow,
  sub: AgentRow,
  amount: number,
  note = '',
  ip?: string,
): { balance: number; sub_balance: number } {
  if (!Number.isInteger(amount) || amount === 0) throw new ApiError(E.BAD_REQUEST, '金额必须为非零整数');
  if (sub.parent_id !== parent.id) throw new ApiError(E.BAD_REQUEST, '只能与直属下级转账');
  const operator: Operator = { type: 'agent', id: parent.id, name: parent.username };
  return transaction(() => {
    const p = getAgent(parent.id)!;
    const s = getAgent(sub.id)!;
    if (amount > 0) {
      if (p.balance < amount) throw new ApiError(E.INSUFFICIENT_BALANCE);
    } else if (s.balance < -amount) {
      throw new ApiError(E.BAD_REQUEST, `下级余额不足，无法撤回（下级余额 ${s.balance}）`);
    }
    const pAfter = p.balance - amount;
    const sAfter = s.balance + amount;
    run('UPDATE agents SET balance = ? WHERE id = ?', pAfter, p.id);
    run('UPDATE agents SET balance = ? WHERE id = ?', sAfter, s.id);
    writeBalanceLog(
      p.id,
      amount > 0 ? 'transfer_out' : 'transfer_in',
      -amount,
      p.balance,
      pAfter,
      operator,
      s.username,
      note,
    );
    writeBalanceLog(
      s.id,
      amount > 0 ? 'transfer_in' : 'transfer_out',
      amount,
      s.balance,
      sAfter,
      operator,
      p.username,
      note,
    );
    addLog('agent_transfer', { ip, operator, targetAgentId: s.id, detail: { amount, note } });
    return { balance: pAfter, sub_balance: sAfter };
  });
}

// ---------- 制卡 ----------

export function agentMakeCards(
  agent: AgentRow,
  appId: string,
  cardTypeId: number,
  cnt: number,
  note: string,
  ip?: string,
) {
  const app = getApp(appId);
  if (!app || app.status === 'disabled') throw new ApiError(E.BAD_REQUEST, '应用不存在或已停用');
  const ct = getCardType(cardTypeId);
  if (!ct || ct.app_id !== appId) throw new ApiError(E.BAD_REQUEST, '卡种不存在');
  const price = agentPrice(agent, ct);
  if (price === null) throw new ApiError(E.NO_PERMISSION_CARD_TYPE);
  const n = Math.min(Math.max(1, Math.floor(cnt)), 1000);
  const total = price * n;
  const operator: Operator = { type: 'agent', id: agent.id, name: agent.username };
  return transaction(() => {
    // 原子扣费：余额不足则 changes = 0
    const r = run(
      `UPDATE agents SET balance = balance - ? WHERE id = ? AND balance >= ? AND status = 'enabled'`,
      total,
      agent.id,
      total,
    );
    if (Number(r.changes) === 0) throw new ApiError(E.INSUFFICIENT_BALANCE, `余额不足，需要 ${total}`);
    const after = getAgent(agent.id)!.balance;
    const { batchId, keys } = generateCards({
      appId,
      cardType: ct,
      count: n,
      note,
      ownerAgentId: agent.id,
      cost: price,
    });
    writeBalanceLog(agent.id, 'make_cards', -total, after + total, after, operator, batchId, `${ct.name} × ${n}`);
    addLog('agent_make_cards', {
      appId,
      ip,
      operator,
      targetAgentId: agent.id,
      detail: { card_type: ct.name, count: n, cost: total, batch_id: batchId },
    });
    return { batch_id: batchId, keys, cost: total, balance: after };
  });
}

// ---------- 统计 ----------

/** 代理（含子树）每日 制卡 / 激活 / 消费。tzOffset：看的人所在的时区（见 limits.ts 的 clientDay），不给就按服务器的时区 */
function agentTrend(agent: AgentRow, days = 7, tzOffset?: string | number) {
  const sub = subtreeWhere(agent);
  const day = clientDay(tzOffset);
  const out: { date: string; made: number; activations: number; spent: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const start = day.start - i * 86400_000,
      end = start + 86400_000;
    out.push({
      date: day.label(start),
      made: count(
        `SELECT COUNT(*) AS c FROM cards WHERE ${sub.sql} AND created_at >= ? AND created_at < ?`,
        ...sub.args,
        start,
        end,
      ),
      activations: count(
        `SELECT COUNT(*) AS c FROM cards WHERE ${sub.sql} AND activated_at >= ? AND activated_at < ?`,
        ...sub.args,
        start,
        end,
      ),
      spent: -(
        one<{ s: number | null }>(
          `SELECT SUM(amount) AS s FROM balance_logs WHERE type = 'make_cards' AND agent_id = ? AND created_at >= ? AND created_at < ?`,
          agent.id,
          start,
          end,
        )?.s ?? 0
      ),
    });
  }
  return out;
}

export function agentStatsForAdmin(agent: AgentRow, tzOffset?: string | number) {
  const now = Date.now();
  return {
    cards: cardStats('owner_agent_id = ?', [agent.id]),
    activations_30d: count(
      'SELECT COUNT(*) AS c FROM cards WHERE owner_agent_id = ? AND activated_at >= ?',
      agent.id,
      now - 30 * 86400_000,
    ),
    spent_30d: -(
      one<{ s: number | null }>(
        `SELECT SUM(amount) AS s FROM balance_logs WHERE type = 'make_cards' AND agent_id = ? AND created_at >= ?`,
        agent.id,
        now - 30 * 86400_000,
      )?.s ?? 0
    ),
    trend: agentTrend(agent, 7, tzOffset),
  };
}

export function agentDashboard(agent: AgentRow, tzOffset?: string | number) {
  const start = clientDay(tzOffset).start;
  const sub = subtreeWhere(agent);
  // 今日逐小时激活（子树内的卡）
  const today_hourly = new Array<number>(24).fill(0);
  for (const r of all<{ h: number; c: number }>(
    `SELECT CAST((activated_at - ?) / 3600000 AS INTEGER) AS h, COUNT(*) AS c FROM cards WHERE ${sub.sql} AND activated_at >= ? GROUP BY h`,
    start,
    ...sub.args,
    start,
  ))
    if (r.h >= 0 && r.h < 24) today_hourly[r.h] = r.c;
  return {
    today_hourly,
    balance: getAgent(agent.id)!.balance,
    today_made: count(`SELECT COUNT(*) AS c FROM cards WHERE ${sub.sql} AND created_at >= ?`, ...sub.args, start),
    today_spent: -(
      one<{ s: number | null }>(
        `SELECT SUM(amount) AS s FROM balance_logs WHERE type = 'make_cards' AND agent_id = ? AND created_at >= ?`,
        agent.id,
        start,
      )?.s ?? 0
    ),
    today_activations: count(
      `SELECT COUNT(*) AS c FROM cards WHERE ${sub.sql} AND activated_at >= ?`,
      ...sub.args,
      start,
    ),
    trend: agentTrend(agent, 7, tzOffset),
  };
}
