/**
 * 数据库层的统一出口。其它模块都从这里导入，不直接碰 db/ 下的文件。实现拆在 db/ 目录：
 *   connection.ts  连接、PRAGMA、文件权限、one / all / run / count、事务
 *   schema.ts      建表语句（新库的完整结构）
 *   migrations.ts  带版本号的迁移
 *   types.ts       行类型
 * 这个文件里留的是跨模块共用的小查询（getApp / getCard …）、日志、口令哈希、安全检查。
 */
import crypto from 'node:crypto';
import { config } from './config.js';
import { one, all, run, count, afterTransaction } from './db/connection.js';
import type {
  AdminRow,
  AppRow,
  CardTypeRow,
  AgentRow,
  CardRow,
  CardDeviceRow,
  AgentNoticeRow,
  AnnouncementRow,
} from './db/types.js';

export * from './db/connection.js';
export * from './db/migrations.js';
export * from './db/types.js';

export function getDevices(cardId: number): CardDeviceRow[] {
  return all<CardDeviceRow>('SELECT * FROM card_devices WHERE card_id = ? ORDER BY bound_at', cardId);
}

/** 当前有效的代理端公告 */
export function getActiveAgentNotices(): Pick<AgentNoticeRow, 'id' | 'title' | 'content' | 'type' | 'created_at'>[] {
  const now = Date.now();
  return all<Pick<AgentNoticeRow, 'id' | 'title' | 'content' | 'type' | 'created_at'>>(
    `SELECT id, title, content, type, created_at FROM agent_notices
     WHERE enabled = 1 AND (start_at IS NULL OR start_at <= ?) AND (end_at IS NULL OR end_at > ?)
     ORDER BY sort, id DESC`,
    now,
    now,
  );
}

/**
 * 「先记日志再抛错」的日志（登录被黑名单拒绝、设备数已满）。
 * login 整个包在事务里，抛错时事务回滚，直接写的话这类日志跟着没了，后台查不到这些尝试。
 * 用这个函数记：在事务里时先排队，等最外层事务提交或回滚之后再单独写入。
 */
export function addLogSurviving(action: string, opts: Parameters<typeof addLog>[1]): void {
  afterTransaction(() => addLog(action, opts));
}

// ---------- 密码 ----------

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [algo, saltHex, hashHex] = stored.split('$');
  if (algo !== 'scrypt' || !saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 32);
  const expected = Buffer.from(hashHex, 'hex');
  return hash.length === expected.length && crypto.timingSafeEqual(hash, expected);
}

// ---------- 初始化 ----------

let warningsCache: { at: number; out: string[] } | null = null;

/**
 * 启动与「系统设置」页共用的安全检查（弱口令、验证码关闭、未信任反代头）。
 * 结果缓存 60 秒（每个管理员一次 scrypt，不能每请求都算）；只返给 super_admin（内容含账号名与弱口令提示）。
 */
export function securityWarnings(): string[] {
  const now = Date.now();
  if (warningsCache && now - warningsCache.at < 60_000) return warningsCache.out;
  const out: string[] = [];
  for (const a of all<AdminRow>('SELECT * FROM admins')) {
    if (verifyPassword('admin123', a.pass_hash))
      out.push(`管理员「${a.username}」仍在使用默认密码 admin123，请立即修改`);
  }
  if (config.adminJwtSecret && config.adminJwtSecret.length < 32)
    out.push('ADMIN_JWT_SECRET 太短（不足 32 字符），请换成随机长字符串，或留空由服务端自动生成');
  if (config.loginCaptcha === 'off') out.push('登录验证码已关闭（LOGIN_CAPTCHA=off），对外部署建议 auto 或 always');
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(config.host);
  // 只监听本机通常意味着在反代之后：此时不信任 X-Forwarded-For，限流与黑名单看到的全是反代 IP
  if (config.trustProxy === false && loopback)
    out.push(
      'HOST 只监听本机但未设置 TRUST_PROXY：若在 Nginx 等反向代理之后，请把 TRUST_PROXY 设为反代地址（如 127.0.0.1），否则限流与黑名单看到的都是反代 IP',
    );
  // true 会信任任何一跳的 X-Forwarded-For，客户端自带伪造头就能冒充别的 IP（含白名单 IP）
  if (config.trustProxy === true)
    out.push(
      'TRUST_PROXY=true 会信任任何来源的 X-Forwarded-For，客户端可伪造 IP 绕过限流 / 黑名单 / 白名单；请改为反代 IP 列表（如 127.0.0.1）',
    );
  warningsCache = { at: now, out };
  return out;
}

/** 模糊搜索的参数转义成 `%...%`，配合 `LIKE ? ESCAPE '\\'` 使用（用户输入里的 % _ 不再当通配符） */
export function likeArg(q: string): string {
  return `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
}

// 起点往前推 10 分钟（正常重启时会话快照的有效期）。从进程启动那一刻算起的话，
// 重启的那几秒里到点的变量永远扫不到——恢复回来的在线客户端看不到版本变化，一直用着旧值。多 +1 一次没有害处
let lastVarsSweep = Date.now() - 10 * 60_000;
/**
 * 定时生效的变量到点时把应用的 vars_version +1，已登录的客户端才会在心跳里看到版本变化去重拉。
 * 每 10 秒扫一次，只看上次扫描到现在之间跨过 start_at 的变量。
 */
export function sweepScheduledVars(now = Date.now()): number {
  const r = run(
    'UPDATE apps SET vars_version = vars_version + 1 WHERE app_id IN (SELECT DISTINCT app_id FROM variables WHERE start_at IS NOT NULL AND start_at > ? AND start_at <= ?)',
    lastVarsSweep,
    now,
  );
  lastVarsSweep = now;
  return Number(r.changes);
}

/** 有管理员 = 已经安装过（安装向导建的，或 ADMIN_PASS 无人值守建的，或升级上来的库里本来就有的） */
export function isInstalled(): boolean {
  return count('SELECT COUNT(*) AS c FROM admins') > 0;
}

/**
 * 空库上建第一个超级管理员。只在显式设置了 ADMIN_PASS 时才这样做（无人值守安装、测试）；
 * 没设置就留给安装向导：部署者在网页上自己定账号密码，不给人人都知道的默认密码。
 */
export function ensureDefaultAdmin(): void {
  if (isInstalled() || !config.adminPass) return;
  run(
    'INSERT INTO admins (username, pass_hash, role, created_at) VALUES (?, ?, ?, ?)',
    config.adminUser,
    hashPassword(config.adminPass),
    'super_admin',
    Date.now(),
  );
  // 密码来自 ADMIN_PASS，不写进日志（journal / pm2 日志会长期保留）
  console.log(
    config.adminPass === 'admin123'
      ? `[init] 已创建超级管理员: ${config.adminUser} / admin123  (请尽快修改密码)`
      : `[init] 已创建超级管理员: ${config.adminUser}（密码为 ADMIN_PASS 的值）`,
  );
}

// ---------- 通用查询 ----------

export function getApp(appId: string): AppRow | undefined {
  return one<AppRow>('SELECT * FROM apps WHERE app_id = ?', appId);
}

export function getCard(cardKey: string): CardRow | undefined {
  return one<CardRow>('SELECT * FROM cards WHERE card_key = ?', cardKey);
}

export function getCardType(id: number): CardTypeRow | undefined {
  return one<CardTypeRow>('SELECT * FROM card_types WHERE id = ?', id);
}

export function getAgent(id: number): AgentRow | undefined {
  return one<AgentRow>('SELECT * FROM agents WHERE id = ?', id);
}

/**
 * 应用当前生效的远程变量。forTrial：只要标了「试用可见」的那些——发给试用会话用。
 * 试用不要卡密、机器码是客户端自己报的，发给试用会话的内容等于发给所有人，所以核心数据默认不在其中。
 */
export function getVars(appId: string, forTrial = false): Record<string, string> {
  const out: Record<string, string> = {};
  // 定时生效的变量到点才下发
  for (const r of all<{ key: string; value: string }>(
    `SELECT key, value FROM variables WHERE app_id = ? AND (start_at IS NULL OR start_at <= ?)${forTrial ? ' AND trial_visible = 1' : ''}`,
    appId,
    Date.now(),
  ))
    out[r.key] = r.value;
  return out;
}

/**
 * 新增或覆盖一个远程变量（不负责 vars_version +1，由调用方统一加）。
 * trial_visible 没给时：新变量为不可见，已有变量保持原设置——旧版本的后台页面、脚本不带这个字段，覆盖时不会把它悄悄改掉。
 */
export function setVar(
  appId: string,
  v: { key: string; value: string; remark: string; start_at: number | null; trial_visible?: boolean },
): void {
  const tv = v.trial_visible === undefined ? null : v.trial_visible ? 1 : 0;
  run(
    `INSERT INTO variables (app_id, key, value, remark, start_at, trial_visible) VALUES (?,?,?,?,?,?)
       ON CONFLICT(app_id, key) DO UPDATE SET value=excluded.value, remark=excluded.remark, start_at=excluded.start_at, trial_visible=COALESCE(?, variables.trial_visible)`,
    appId,
    v.key,
    v.value,
    v.remark,
    v.start_at,
    tv ?? 0,
    tv,
  );
}

/** 当前有效公告 */
export function getActiveAnnouncements(appId: string): Pick<AnnouncementRow, 'id' | 'title' | 'content' | 'type'>[] {
  const now = Date.now();
  return all<Pick<AnnouncementRow, 'id' | 'title' | 'content' | 'type'>>(
    `SELECT id, title, content, type FROM announcements
     WHERE app_id = ? AND enabled = 1 AND (start_at IS NULL OR start_at <= ?) AND (end_at IS NULL OR end_at > ?)
     ORDER BY sort, id DESC`,
    appId,
    now,
    now,
  );
}

export function isBlacklisted(appId: string, type: 'ip' | 'hwid', value: string): boolean {
  const now = Date.now();
  // 白名单优先（全局或本应用的白名单条目让同值的拉黑失效）
  if (
    count(
      `SELECT COUNT(*) AS c FROM blacklist WHERE list = 'white' AND type = ? AND value = ? AND (app_id IS NULL OR app_id = ?) AND (expire_at IS NULL OR expire_at > ?)`,
      type,
      value,
      appId,
      now,
    ) > 0
  )
    return false;
  return (
    count(
      `SELECT COUNT(*) AS c FROM blacklist WHERE list = 'black' AND type = ? AND value = ? AND (app_id IS NULL OR app_id = ?) AND (expire_at IS NULL OR expire_at > ?)`,
      type,
      value,
      appId,
      now,
    ) > 0
  );
}

/** 白名单 IP（任一应用或全局）不限流 */
export function isWhitelistedIp(ip: string): boolean {
  return (
    count(
      `SELECT COUNT(*) AS c FROM blacklist WHERE list = 'white' AND type = 'ip' AND value = ? AND (expire_at IS NULL OR expire_at > ?)`,
      ip,
      Date.now(),
    ) > 0
  );
}

export interface Operator {
  type: 'admin' | 'agent' | 'client' | 'system';
  id?: number | null;
  name?: string;
}
export const SYSTEM_OP: Operator = { type: 'system', name: 'system' };
const CLIENT_OP: Operator = { type: 'client', name: '' };

export function addLog(
  action: string,
  opts: {
    appId?: string | null;
    cardKey?: string | null;
    ip?: string | null;
    detail?: unknown;
    operator?: Operator;
    targetAgentId?: number | null;
  },
): void {
  const op = opts.operator ?? CLIENT_OP;
  run(
    `INSERT INTO logs (app_id, card_key, action, ip, detail, operator_type, operator_id, operator_name, target_agent_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    opts.appId ?? null,
    opts.cardKey ?? null,
    action,
    opts.ip ?? null,
    opts.detail === undefined ? null : typeof opts.detail === 'string' ? opts.detail : JSON.stringify(opts.detail),
    op.type,
    op.id ?? null,
    op.name ?? '',
    opts.targetAgentId ?? null,
    Date.now(),
  );
}

/**
 * 清理过期日志（保留期可配置，见 config.logRetentionDays / logRetentionOpDays）：
 * 管理员、代理的操作记录按 opDays，其余（客户端、系统）按 days；0 = 这一类不清理。返回删掉的条数。
 */
export function pruneLogs(
  days = config.logRetentionDays,
  opDays = config.logRetentionOpDays,
  now = Date.now(),
): number {
  let n = 0;
  if (days > 0)
    n += Number(
      run(`DELETE FROM logs WHERE operator_type NOT IN ('admin', 'agent') AND created_at < ?`, now - days * 86400_000)
        .changes,
    );
  if (opDays > 0)
    n += Number(
      run(`DELETE FROM logs WHERE operator_type IN ('admin', 'agent') AND created_at < ?`, now - opDays * 86400_000)
        .changes,
    );
  return n;
}
