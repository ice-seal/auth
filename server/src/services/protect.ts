/**
 * 防破解相关的服务端能力。接入方式与每一项能防什么、防不了什么，见 docs/防破解接入指南.md。
 *
 * 1. 程序指纹：客户端登录时上报自身文件的 SHA-256，服务端对照后台登记过的指纹，对不上就记日志或拒绝登录。
 * 2. 风险信号：只看服务端自己记的日志（登录 IP 数、顶号次数、设备数已满、解绑、指纹不符、云函数超量、客户端上报 / 提醒），
 *    把可疑的卡列出来给管理员看。不依赖客户端诚实，也不自动封卡（网吧 / NAT / 正常换机都会误伤）。
 * 3. 客户端提醒（client warn）：客户端发现了「可疑但不确定」的情况时只留一条记录，不封卡——
 *    比如关键系统函数被挂钩，破解工具会这么做，安全软件也会。
 *
 * 「让程序离开服务器就缺东西」这件最重要的事不需要专门的接口：核心数据放远程变量（登录后下发），
 * 核心算法放云函数。不另设「数据密钥 + 加密数据包」这样的机制：那样每次发版都要额外生成一个包。
 */
import { all, one, run, count, addLog, addLogSurviving, type AppRow } from '../db.js';
import { ApiError, E } from '../errors.js';

// ---------------------------------------------------------------- 程序指纹

export const INTEGRITY_MODES = ['off', 'log', 'enforce'] as const;
const FILE_HASH_RE = /^[0-9a-f]{64}$/;

export interface FingerprintRow {
  id: number;
  app_id: string;
  sha256: string;
  version: string;
  remark: string;
  created_at: number;
}

export function listFingerprints(appId: string): FingerprintRow[] {
  return all<FingerprintRow>('SELECT * FROM app_fingerprints WHERE app_id = ? ORDER BY id DESC', appId);
}
export function addFingerprint(appId: string, sha256: string, version: string, remark: string): FingerprintRow {
  const hash = sha256.toLowerCase();
  if (!FILE_HASH_RE.test(hash)) throw new ApiError(E.BAD_REQUEST, '指纹应为 64 位十六进制的 SHA-256');
  if (one('SELECT 1 AS x FROM app_fingerprints WHERE app_id = ? AND sha256 = ?', appId, hash))
    throw new ApiError(E.BAD_REQUEST, '这个指纹已经登记过了');
  const r = run(
    'INSERT INTO app_fingerprints (app_id, sha256, version, remark, created_at) VALUES (?,?,?,?,?)',
    appId,
    hash,
    version,
    remark,
    Date.now(),
  );
  return one<FingerprintRow>('SELECT * FROM app_fingerprints WHERE id = ?', Number(r.lastInsertRowid))!;
}
export function deleteFingerprint(appId: string, id: number): boolean {
  return Number(run('DELETE FROM app_fingerprints WHERE app_id = ? AND id = ?', appId, id).changes) > 0;
}

/**
 * 登录 / 试用时的程序校验。
 * - 模式 off，或者还没登记任何指纹：不校验（没登记就开「拒绝」会把所有人挡在外面，所以空列表视同没开）。
 * - 上报的指纹在登记列表里：通过。
 * - 否则（没上报，或对不上）：记一条 integrity_fail 日志；模式 enforce 时拒绝登录（1027）。
 * 指纹是客户端自己报的，改程序的人可以连它一起伪造——它挡的是「改几个字节就发出去」的低成本破解，并给服务端留下记录。
 */
export function checkIntegrity(
  app: AppRow,
  fileHash: string | undefined,
  ctx: { cardKey?: string; hwid: string; ip: string; version: string },
): void {
  const mode = app.integrity_mode;
  if (mode !== 'log' && mode !== 'enforce') return;
  const known = all<{ sha256: string }>('SELECT sha256 FROM app_fingerprints WHERE app_id = ?', app.app_id);
  if (known.length === 0) return;
  if (fileHash && known.some((k) => k.sha256 === fileHash)) return;
  addLogSurviving('integrity_fail', {
    appId: app.app_id,
    cardKey: ctx.cardKey,
    ip: ctx.ip,
    detail: { hwid: ctx.hwid, version: ctx.version, file_hash: fileHash ?? null, enforced: mode === 'enforce' },
  });
  if (mode === 'enforce') throw new ApiError(E.INTEGRITY_FAILED);
}

// ---------------------------------------------------------------- 客户端提醒

/** 同一张卡（试用按 IP）一小时内最多记这么多条提醒，超出的悄悄丢掉：客户端每个心跳周期都可能报一次，不能让它刷日志 */
const WARN_MAX_PER_HOUR = 6;

/** 记一条 client_warn。与 report（封卡 + 拉黑）不同，它只留记录：这张卡会出现在「风险卡密」里，封不封由管理员看过之后决定 */
export function noteClientWarn(
  s: { appId: string; cardKey: string | null; hwid: string | null; trial: boolean },
  reason: string,
  ip: string,
  now = Date.now(),
): void {
  const text = reason.trim().slice(0, 200) || '客户端发现可疑环境';
  const since = now - 3600_000;
  const n = s.cardKey
    ? count(
        `SELECT COUNT(*) AS c FROM logs WHERE action = 'client_warn' AND card_key = ? AND created_at > ?`,
        s.cardKey,
        since,
      )
    : count(
        `SELECT COUNT(*) AS c FROM logs WHERE action = 'client_warn' AND app_id = ? AND card_key IS NULL AND ip = ? AND created_at > ?`,
        s.appId,
        ip,
        since,
      );
  if (n >= WARN_MAX_PER_HOUR) return;
  addLog('client_warn', {
    appId: s.appId,
    cardKey: s.cardKey,
    ip,
    detail: { hwid: s.hwid ?? '', reason: text, trial: s.trial || undefined },
  });
}

// ---------------------------------------------------------------- 风险信号

/** 触发「可疑」的阈值（时间窗内）。偏保守：宁可少报，不要把正常用户列出来 */
export const RISK_THRESHOLDS = { ips: 4, kicks: 5, deviceLimit: 3, unbinds: 3 } as const;

export interface RiskRow {
  card_key: string;
  app_id: string | null;
  ips: number;
  logins: number;
  kicks: number;
  device_limit: number;
  unbinds: number;
  integrity_fails: number;
  reports: number;
  func_limits: number;
  warns: number;
  last_at: number;
  reasons: string[];
}

/**
 * 最近 hours 小时里可疑的卡（最多 200 张，最可疑的在前）。全部来自服务端自己记的日志：
 * - 登录 IP 很多：一张卡被多人分着用（配合伪造同一个机器码）；
 * - 顶号很多：单点登录的应用里多人抢同一张卡；
 * - 「设备数已满」被拒很多次：在试别人的卡；
 * - 解绑很多次；指纹不符；客户端上报过异常；
 * - 云函数调用超出每日上限（在批量试输入）；客户端提醒过可疑环境（没有封卡的那种上报）。
 */
export function riskCards(appId: string | undefined, hours: number, now = Date.now()): RiskRow[] {
  const since = now - Math.max(1, Math.min(24 * 30, hours)) * 3600_000;
  const t = RISK_THRESHOLDS;
  const rows = all<Omit<RiskRow, 'reasons'>>(
    `SELECT card_key, MAX(app_id) AS app_id,
       COUNT(DISTINCT CASE WHEN action IN ('login', 'activate', 'login_device_bind') THEN ip END) AS ips,
       SUM(action IN ('login', 'activate')) AS logins,
       SUM(action = 'kick_other') AS kicks,
       SUM(action = 'login_device_limit') AS device_limit,
       SUM(action = 'unbind') AS unbinds,
       SUM(action = 'integrity_fail') AS integrity_fails,
       SUM(action = 'client_report') AS reports,
       SUM(action = 'func_limit') AS func_limits,
       SUM(action = 'client_warn') AS warns,
       MAX(created_at) AS last_at
     FROM logs
     WHERE created_at >= ? AND card_key IS NOT NULL ${appId ? 'AND app_id = ?' : ''}
     GROUP BY card_key
     HAVING ips >= ${t.ips} OR kicks >= ${t.kicks} OR device_limit >= ${t.deviceLimit} OR unbinds >= ${t.unbinds} OR integrity_fails > 0 OR reports > 0 OR func_limits > 0 OR warns > 0
     ORDER BY (integrity_fails > 0) + (reports > 0) DESC, ips + kicks + device_limit + unbinds DESC, last_at DESC
     LIMIT 200`,
    ...(appId ? [since, appId] : [since]),
  );
  return rows.map((r) => {
    const reasons: string[] = [];
    if (r.reports > 0) reasons.push('客户端上报过异常');
    if (r.integrity_fails > 0) reasons.push(`程序指纹不符 ${r.integrity_fails} 次`);
    if (r.ips >= t.ips) reasons.push(`${r.ips} 个不同 IP 登录`);
    if (r.kicks >= t.kicks) reasons.push(`顶号 ${r.kicks} 次`);
    if (r.device_limit >= t.deviceLimit) reasons.push(`设备数已满被拒 ${r.device_limit} 次`);
    if (r.func_limits > 0) reasons.push(`云函数调用超出每日上限 ${r.func_limits} 次`);
    if (r.warns > 0) reasons.push(`客户端提醒可疑环境 ${r.warns} 次`);
    if (r.unbinds >= t.unbinds) reasons.push(`解绑 ${r.unbinds} 次`);
    return { ...r, reasons };
  });
}
