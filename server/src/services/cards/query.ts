/** 不登录查询卡密状态；客户端上报异常（封卡、拉黑机器码） */
import { run, addLog, getCard, isBlacklisted, type AppRow } from '../../db.js';
import { ApiError, E } from '../../errors.js';
import { kickCard, kickTrial, destroySession, type Session } from '../../session.js';
import * as cs from '../card-state.js';
import { liftExpiredBan, deviceCount } from './checks.js';
import { effectiveMaxUnbinds } from './unbind.js';

// ---------- 查询 / 上报 ----------

export type QueryStatus = 'unused' | 'active' | 'expired' | 'banned' | 'frozen';

/** 不登录、不绑设备，只凭卡密查看状态 */
export function queryCard(app: AppRow, cardKey: string, now = Date.now()) {
  const card = getCard(cardKey);
  if (!card || card.app_id !== app.app_id) throw new ApiError(E.CARD_NOT_FOUND);
  liftExpiredBan(card, now);
  // 与后台列表 / 登录(1023) 一致，未使用但被冻结的卡也是冻结中
  let status: QueryStatus = cs.displayStatus(card, app.frozen_at !== null, now);
  // 计点卡点数用完，和到期一样登录不了，状态也报「已到期」（points 字段给出 0）
  if (status === 'active' && card.points !== null && card.points <= 0) status = 'expired';
  const remaining = cs.displayRemainingSeconds(card, now);
  return {
    card_key: card.card_key,
    card_type: card.card_type,
    status,
    activated_at: card.activated_at,
    expire_at: card.expire_at,
    remaining_seconds: remaining,
    max_devices: card.max_devices,
    devices_used: deviceCount(card.id),
    unbind_count: card.unbind_count,
    max_unbinds: effectiveMaxUnbinds(app, card),
    ban_until: card.status === 'banned' ? card.ban_until : null,
    note: card.note,
    points: card.points,
    points_total: card.points_total,
    server_time: now,
  };
}

/**
 * 客户端自助拉黑：客户端自己检测到被篡改 / 破解时调用。
 * 当前登录的卡永久封禁（banned_by = 'client'，代理不能解封），当前机器码加入该应用黑名单；不拉黑 IP（网吧 / 公司 NAT 会误伤）。
 * 会话随即销毁，之后同卡同机器都登录不上，只能由管理员在后台处理。
 */
const TRIAL_REPORT_BLOCK_MS = 7 * 86400_000;

export function reportTamper(session: Session, app: AppRow, reason: string, ip: string): void {
  if (!session.cardKey && !session.trial) throw new ApiError(E.NOT_LOGGED_IN);
  const now = Date.now();
  const hwid = session.hwid ?? '';
  const text = reason.trim().slice(0, 200) || '客户端检测到异常';
  if (session.cardKey) {
    const card = getCard(session.cardKey);
    if (card && card.app_id === app.app_id && card.status !== 'banned') {
      run(
        `UPDATE cards SET status='banned', ban_until=NULL, banned_by='client', ban_reason=?, ban_freeze=0 WHERE id=?`,
        '客户端上报：' + text,
        card.id,
      );
      kickCard(card.card_key, E.CARD_BANNED);
    }
  } else {
    kickTrial(app.app_id, hwid, E.BLACKLISTED);
  }
  if (hwid && !isBlacklisted(app.app_id, 'hwid', hwid)) {
    // 持卡会话上报 → 机器码永久拉黑（要赔上一张卡）；试用会话上报 → 只拉黑 7 天并在备注里标明来源。
    // 试用不要卡，机器码是客户端自己报的：永久拉黑的话，任何人都能拿别人的机器码申请试用再上报，把对方拉黑
    const trialReport = !session.cardKey;
    run(
      'INSERT INTO blacklist (app_id, type, value, note, expire_at, created_at) VALUES (?,?,?,?,?,?)',
      app.app_id,
      'hwid',
      hwid,
      (trialReport ? '试用会话上报（7 天后自动失效）：' : '客户端上报：') + text,
      trialReport ? now + TRIAL_REPORT_BLOCK_MS : null,
      now,
    );
  }
  addLog('client_report', {
    appId: app.app_id,
    cardKey: session.cardKey,
    ip,
    detail: { hwid, reason: text, trial: session.trial || undefined },
  });
  destroySession(session.id);
}
