/** 心跳与在线状态校验 */
import { getApp, getCard, isBlacklisted, type AppRow, type CardRow, type TrialRow } from '../../db.js';
import { ApiError, E } from '../../errors.js';
import { onlineCount, type Session } from '../../session.js';
import {
  compareVersion,
  updateInfo,
  assertAppUsable,
  assertCardAlive,
  remainingSeconds,
  findDevice,
} from './checks.js';
import { getTrial } from './trial.js';

// ---------- 心跳 ----------

/**
 * 已登录会话是否仍然有效（心跳与取变量共用）：被踢 / 应用停用或冻结 / 机器码拉黑 / 卡封禁、冻结、到期、设备被解绑 / 试用结束
 * 都会抛出对应错误码。
 */
export function assertSessionAlive(session: Session): {
  app: AppRow;
  card: CardRow | null;
  trial: TrialRow | null;
  now: number;
} {
  if (!session.cardKey && !session.trial) throw new ApiError(E.NOT_LOGGED_IN);
  if (session.kickedCode) throw new ApiError(session.kickedCode);
  const app = getApp(session.appId);
  if (!app) throw new ApiError(E.APP_DISABLED);
  assertAppUsable(app);
  // 最低版本对已经在线的会话同样生效：只在登录时检查的话，调高最低版本后旧版本客户端只要不退出就一直在线。
  // 它们在下一次心跳 / 取变量时收到 1008（带 update 信息）并下线。用来在修了客户端里的安全问题之后把旧版本清出去。
  if (app.min_version && compareVersion(session.version ?? '0', app.min_version) < 0) {
    throw new ApiError(E.VERSION_TOO_LOW, undefined, { update: updateInfo(app) });
  }
  const now = Date.now();
  if (isBlacklisted(app.app_id, 'hwid', session.hwid ?? '')) throw new ApiError(E.BLACKLISTED);
  if (session.trial) {
    const t = getTrial(app.app_id, session.hwid ?? '');
    // 后台关掉试用后，在线的试用会话在下一次心跳结束（不等各自的试用到期）
    if (!app.trial_enabled || !t || t.expire_at <= now) throw new ApiError(E.TRIAL_ENDED);
    return { app, card: null, trial: t, now };
  }
  const card = getCard(session.cardKey!);
  if (!card) throw new ApiError(E.CARD_NOT_FOUND);
  assertCardAlive(card, now);
  if (session.hwid && !findDevice(card.id, session.hwid)) throw new ApiError(E.HWID_MISMATCH, '当前设备已被解绑');
  return { app, card, trial: null, now };
}

export function heartbeat(session: Session, ip: string) {
  const { app, card, trial, now } = assertSessionAlive(session);
  // 握手后才被拉黑的 IP，下一次心跳就下线（只在握手时查不够）
  if (isBlacklisted(app.app_id, 'ip', ip)) throw new ApiError(E.BLACKLISTED);
  // 心跳顺带告知在线人数、是否有新版本（按登录时上报的版本比较）、IP 是否与握手时不同（客户端自行决定是否在意）
  const extra = {
    vars_version: app.vars_version,
    online: onlineCount(app.app_id),
    update_available: !!app.latest_version && compareVersion(session.version ?? '0', app.latest_version) < 0,
    ip_changed: ip !== session.ip,
  };
  if (trial) {
    return {
      server_time: now,
      expire_at: trial.expire_at,
      remaining_seconds: Math.max(0, Math.floor((trial.expire_at - now) / 1000)),
      points: null,
      ...extra,
    };
  }
  return {
    server_time: now,
    expire_at: card!.expire_at,
    remaining_seconds: remainingSeconds(card!, now),
    points: card!.points, // 剩余点数；null = 不计点的卡
    ...extra,
  };
}
