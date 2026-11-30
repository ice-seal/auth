/** 卡密登录：激活、绑设备、单点登录 */
import {
  run,
  addLog,
  addLogSurviving,
  getCard,
  getVars,
  getActiveAnnouncements,
  isBlacklisted,
  type AppRow,
  type CardRow,
} from '../../db.js';
import { ApiError, E } from '../../errors.js';
import { checkIntegrity } from '../protect.js';
import { getCardData } from '../card-extras.js';
import { bindSessionToCard, kickCard, onlineCount, type Session } from '../../session.js';
import * as cs from '../card-state.js';
import {
  compareVersion,
  updateInfo,
  assertAppUsable,
  assertCardAlive,
  remainingSeconds,
  deviceCount,
  findDevice,
} from './checks.js';

// ---------- 登录 ----------

export interface LoginInput {
  cardKey: string;
  hwid: string;
  version: string;
  ip: string;
  /** 客户端上报的自身文件 SHA-256（小写十六进制），用于程序指纹校验 */
  fileHash?: string;
}

function loginResponse(app: AppRow, card: CardRow, now: number) {
  return {
    card_key: card.card_key,
    card_type: card.card_type,
    expire_at: card.expire_at,
    remaining_seconds: remainingSeconds(card, now),
    heartbeat_interval: app.heartbeat_interval,
    server_time: now,
    vars: getVars(app.app_id),
    vars_version: app.vars_version,
    update: updateInfo(app),
    notices: getActiveAnnouncements(app.app_id),
    note: card.note,
    max_devices: card.max_devices,
    devices_used: deviceCount(card.id),
    is_trial: false,
    online: onlineCount(app.app_id),
    points: card.points, // 剩余点数；null = 不计点的卡
    card_data: getCardData(card.id), // 这张卡自己的数据
  };
}

export function loginCard(session: Session, app: AppRow, input: LoginInput) {
  assertAppUsable(app);
  if (isBlacklisted(app.app_id, 'hwid', input.hwid)) {
    addLogSurviving('login_blacklisted', {
      appId: app.app_id,
      cardKey: input.cardKey,
      ip: input.ip,
      detail: { hwid: input.hwid },
    });
    throw new ApiError(E.BLACKLISTED);
  }
  const now = Date.now();
  const card = getCard(input.cardKey);
  if (!card || card.app_id !== app.app_id) throw new ApiError(E.CARD_NOT_FOUND);
  assertCardAlive(card, now);
  // 计点卡的点数用完了就不能再登录（已经在线的会话不踢，让扣到 0 的那一次操作做完）
  if (card.points !== null && card.points <= 0) throw new ApiError(E.POINTS_EXHAUSTED, '点数已用完');

  if (app.min_version && compareVersion(input.version, app.min_version) < 0) {
    throw new ApiError(E.VERSION_TOO_LOW, undefined, { update: updateInfo(app) });
  }
  // 程序指纹。放在卡密有效之后：拿不出有效卡的人探测不到指纹对不对
  checkIntegrity(app, input.fileHash, {
    cardKey: card.card_key,
    hwid: input.hwid,
    ip: input.ip,
    version: input.version,
  });

  if (card.status === 'unused') {
    // 首次激活：开始计时并绑定第一台设备
    const expireAt = cs.expireAtOnActivate(card.duration_seconds, now);
    run(
      `UPDATE cards SET status='active', activated_at=?, expire_at=?, last_login_at=?, last_ip=?, login_count=login_count+1 WHERE id=?`,
      now,
      expireAt,
      now,
      input.ip,
      card.id,
    );
    run(
      'INSERT INTO card_devices (card_id, hwid, bound_at, last_login_at, last_ip, login_count) VALUES (?,?,?,?,?,1)',
      card.id,
      input.hwid,
      now,
      now,
      input.ip,
    );
    addLog('activate', {
      appId: app.app_id,
      cardKey: card.card_key,
      ip: input.ip,
      detail: { hwid: input.hwid, version: input.version },
    });
  } else {
    const dev = findDevice(card.id, input.hwid);
    if (dev) {
      run(
        'UPDATE card_devices SET last_login_at=?, last_ip=?, login_count=login_count+1 WHERE id=?',
        now,
        input.ip,
        dev.id,
      );
    } else {
      const used = deviceCount(card.id);
      if (used >= card.max_devices) {
        addLogSurviving('login_device_limit', {
          appId: app.app_id,
          cardKey: card.card_key,
          ip: input.ip,
          detail: { got: input.hwid, used, max: card.max_devices },
        });
        throw new ApiError(E.DEVICE_LIMIT);
      }
      run(
        'INSERT INTO card_devices (card_id, hwid, bound_at, last_login_at, last_ip, login_count) VALUES (?,?,?,?,?,1)',
        card.id,
        input.hwid,
        now,
        now,
        input.ip,
      );
      addLog('login_device_bind', {
        appId: app.app_id,
        cardKey: card.card_key,
        ip: input.ip,
        detail: { hwid: input.hwid, used: used + 1, max: card.max_devices },
      });
    }
    run(`UPDATE cards SET last_login_at=?, last_ip=?, login_count=login_count+1 WHERE id=?`, now, input.ip, card.id);
  }

  // 单点登录：同一设备上的旧会话被踢；不同设备互不影响
  if (!app.allow_multi_login) {
    const n = kickCard(card.card_key, E.KICKED, session.id, input.hwid);
    if (n > 0)
      addLog('kick_other', {
        appId: app.app_id,
        cardKey: card.card_key,
        ip: input.ip,
        detail: { kicked: n, hwid: input.hwid },
      });
  }
  bindSessionToCard(session, card.card_key, input.hwid, input.version);
  session.heartbeatInterval = app.heartbeat_interval;
  addLog('login', { appId: app.app_id, cardKey: card.card_key, ip: input.ip, detail: { version: input.version } });

  return loginResponse(app, getCard(card.card_key)!, now);
}
