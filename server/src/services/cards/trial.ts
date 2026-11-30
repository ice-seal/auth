/** 试用（按机器码，不生成试用卡） */
import {
  run,
  one,
  addLog,
  getVars,
  getActiveAnnouncements,
  isBlacklisted,
  isWhitelistedIp,
  type AppRow,
  type TrialRow,
} from '../../db.js';
import { config } from '../../config.js';
import { ApiError, E } from '../../errors.js';
import { checkIntegrity } from '../protect.js';
import { bindSessionToTrial, kickTrial, onlineCount, type Session } from '../../session.js';
import { compareVersion, updateInfo, assertAppUsable } from './checks.js';

// ---------- 试用（按机器码，不生成试用卡） ----------

function trialResponse(app: AppRow, t: TrialRow, now: number) {
  return {
    card_key: '',
    card_type: '试用',
    expire_at: t.expire_at,
    remaining_seconds: Math.max(0, Math.floor((t.expire_at - now) / 1000)),
    heartbeat_interval: app.heartbeat_interval,
    server_time: now,
    vars: getVars(app.app_id, true), // 试用会话只拿标了「试用可见」的变量
    vars_version: app.vars_version,
    update: updateInfo(app),
    notices: getActiveAnnouncements(app.app_id),
    note: '',
    max_devices: 1,
    devices_used: 1,
    is_trial: true,
    online: onlineCount(app.app_id),
    points: null,
    card_data: {},
  };
}

/** IP → 今日新建试用条数 */
const trialCreates = new Map<string, { day: number; count: number }>();

export function getTrial(appId: string, hwid: string): TrialRow | undefined {
  return one<TrialRow>('SELECT * FROM trials WHERE app_id = ? AND hwid = ?', appId, hwid);
}

export function trialLogin(
  session: Session,
  app: AppRow,
  hwid: string,
  version: string,
  ip: string,
  fileHash?: string,
) {
  assertAppUsable(app);
  if (!app.trial_enabled) throw new ApiError(E.TRIAL_DISABLED);
  if (isBlacklisted(app.app_id, 'hwid', hwid)) throw new ApiError(E.BLACKLISTED);
  if (app.min_version && compareVersion(version, app.min_version) < 0) {
    throw new ApiError(E.VERSION_TOO_LOW, undefined, { update: updateInfo(app) });
  }
  checkIntegrity(app, fileHash, { hwid, ip, version });
  const now = Date.now();
  let t = getTrial(app.app_id, hwid);
  if (!t) {
    // 同一 IP 每天新建试用记录限量（随机机器码刷 trials 表）；白名单 IP 不限
    if (!isWhitelistedIp(ip)) {
      const day = Math.floor(now / 86400_000);
      const rec = trialCreates.get(ip);
      const n = rec && rec.day === day ? rec.count : 0;
      if (n >= config.trialPerIpPerDay) throw new ApiError(E.RATE_LIMIT, '今日试用申请过多，请明天再试');
      if (trialCreates.size > 50_000) for (const [k, v] of trialCreates) if (v.day !== day) trialCreates.delete(k);
      trialCreates.set(ip, { day, count: n + 1 });
    }
    // 首次试用：按应用的试用时长记一条到期
    const expireAt = now + Math.max(60, app.trial_seconds) * 1000;
    run(
      'INSERT INTO trials (app_id, hwid, created_at, expire_at, last_login_at, last_ip, login_count) VALUES (?,?,?,?,?,?,0)',
      app.app_id,
      hwid,
      now,
      expireAt,
      now,
      ip,
    );
    t = getTrial(app.app_id, hwid)!;
    addLog('trial_start', { appId: app.app_id, ip, detail: { hwid, seconds: app.trial_seconds } });
  }
  if (t.expire_at <= now) throw new ApiError(E.TRIAL_ENDED);
  run('UPDATE trials SET last_login_at = ?, last_ip = ?, login_count = login_count + 1 WHERE id = ?', now, ip, t.id);
  if (!app.allow_multi_login) kickTrial(app.app_id, hwid, E.KICKED, session.id);
  bindSessionToTrial(session, hwid, version);
  session.heartbeatInterval = app.heartbeat_interval;
  addLog('trial_login', { appId: app.app_id, ip, detail: { hwid, version } });
  return trialResponse(app, { ...t, login_count: t.login_count + 1, last_login_at: now, last_ip: ip }, now);
}
