/** 解绑与换绑：用户自助解绑、后台解绑单台 / 整应用清理、换绑 */
import {
  run,
  all,
  addLog,
  getCard,
  getCardType,
  getDevices,
  type AppRow,
  type CardRow,
  type CardDeviceRow,
  type Operator,
} from '../../db.js';
import { ApiError, E } from '../../errors.js';
import { kickCard } from '../../session.js';
import * as cs from '../card-state.js';
import { assertAppUsable, liftExpiredBan, deviceCount, findDevice } from './checks.js';

// ---------- 解绑 ----------

/** 用户自助解绑当前设备（计次、扣时） */
export function unbindCard(app: AppRow, cardKey: string, hwid: string, ip: string) {
  assertAppUsable(app);
  const card = getCard(cardKey);
  if (!card || card.app_id !== app.app_id) throw new ApiError(E.CARD_NOT_FOUND);
  liftExpiredBan(card);
  if (card.status === 'banned') throw new ApiError(E.CARD_BANNED);
  if (card.status === 'unused') throw new ApiError(E.CARD_NOT_ACTIVATED);
  if (card.frozen_by) throw new ApiError(E.FROZEN, '卡密冻结中，解冻后再解绑');
  // 当前设备已绑定 → 解绑它；否则（在网吧用过、回家换了机器）按卡密解绑最早绑定的那台设备。
  // 卡密本身就是凭证，知道卡密的人本来就能登录并把对方踢下线，所以不要求必须在旧设备上操作；次数与扣时照算。
  const devices = getDevices(card.id);
  if (devices.length === 0) throw new ApiError(E.HWID_MISMATCH, '该卡当前没有绑定任何设备，可直接登录');
  const dev = devices.find((d) => d.hwid === hwid) ?? [...devices].sort((a, b) => a.bound_at - b.bound_at)[0]!;
  const limit = effectiveMaxUnbinds(app, card);
  const now = Date.now();

  // 卡种周期免费解绑：从激活起每 period 天为一个周期，每周期前 free_unbinds 次不计次、不扣时
  const ct = card.card_type_id !== null ? getCardType(card.card_type_id) : undefined;
  const plan = cs.planUnbind(card, ct, limit, app.unbind_deduct_hours, now);
  if (plan.overLimit) throw new ApiError(E.UNBIND_LIMIT);
  const { free, freeLeft, periodIdx, periodUsed, expireAt } = plan;
  run('DELETE FROM card_devices WHERE id = ?', dev.id);
  run(
    'UPDATE cards SET unbind_count=unbind_count+?, expire_at=?, period_idx=?, period_free_used=? WHERE id=?',
    free ? 0 : 1,
    expireAt,
    periodIdx,
    periodUsed,
    card.id,
  );
  kickCard(card.card_key, E.HWID_MISMATCH, undefined, dev.hwid);
  addLog('unbind', {
    appId: app.app_id,
    cardKey: card.card_key,
    ip,
    detail: {
      hwid: dev.hwid,
      from_hwid: hwid,
      remote: dev.hwid !== hwid || undefined,
      deduct_hours: free ? 0 : app.unbind_deduct_hours,
      free: free || undefined,
    },
  });
  return {
    unbind_count: card.unbind_count + (free ? 0 : 1),
    max_unbinds: limit,
    expire_at: expireAt,
    devices_used: deviceCount(card.id),
    max_devices: card.max_devices,
    free,
    free_left: freeLeft,
  };
}

/** 整应用清理绑定：解绑该应用所有卡的所有设备（不计次、不扣时），在线会话收到 1004 */
export function unbindAllDevices(app: AppRow, operator: Operator, ip: string): { cards: number; devices: number } {
  const rows = all<{ card_key: string; n: number }>(
    'SELECT c.card_key, COUNT(d.id) AS n FROM cards c JOIN card_devices d ON d.card_id = c.id WHERE c.app_id = ? GROUP BY c.id',
    app.app_id,
  );
  let devices = 0;
  for (const r of rows) {
    devices += r.n;
    kickCard(r.card_key, E.HWID_MISMATCH);
  }
  run('DELETE FROM card_devices WHERE card_id IN (SELECT id FROM cards WHERE app_id = ?)', app.app_id);
  addLog('admin_unbind_all', { appId: app.app_id, ip, operator, detail: { cards: rows.length, devices } });
  return { cards: rows.length, devices };
}

/** 该卡的有效解绑上限 = 应用上限 + 单卡追加（应用不限 -1 时仍为 -1） */
export function effectiveMaxUnbinds(app: AppRow, card: Pick<CardRow, 'extra_unbinds'>): number {
  return cs.effectiveMaxUnbinds(app.max_unbinds, card.extra_unbinds);
}

/** 后台解绑某一台设备（不计次） */
export function unbindDevice(card: CardRow, hwid: string, operator: Operator, ip?: string): number {
  const dev = findDevice(card.id, hwid);
  if (!dev) throw new ApiError(E.BAD_REQUEST, '该设备未绑定此卡');
  run('DELETE FROM card_devices WHERE id = ?', dev.id);
  kickCard(card.card_key, E.HWID_MISMATCH, undefined, hwid);
  addLog('unbind_device', { appId: card.app_id, cardKey: card.card_key, ip, operator, detail: { hwid } });
  return deviceCount(card.id);
}

/** 换绑：把某台已绑定设备改成新机器码（不计入解绑次数） */
export function rebindDevice(card: CardRow, oldHwid: string | null, newHwid: string, operator: Operator, ip?: string) {
  const devices = getDevices(card.id);
  if (devices.length === 0) throw new ApiError(E.BAD_REQUEST, '该卡尚未绑定设备');
  let dev: CardDeviceRow | undefined;
  if (oldHwid) dev = devices.find((d) => d.hwid === oldHwid);
  else if (devices.length === 1) dev = devices[0];
  else throw new ApiError(E.BAD_REQUEST, '该卡绑定了多台设备，请指定要更换的设备');
  if (!dev) throw new ApiError(E.BAD_REQUEST, '该设备未绑定此卡');
  if (devices.some((d) => d.hwid === newHwid)) throw new ApiError(E.BAD_REQUEST, '新机器码已绑定在此卡上');
  run('UPDATE card_devices SET hwid = ?, bound_at = ? WHERE id = ?', newHwid, Date.now(), dev.id);
  kickCard(card.card_key, E.HWID_MISMATCH, undefined, dev.hwid);
  addLog('rebind', {
    appId: card.app_id,
    cardKey: card.card_key,
    ip,
    operator,
    detail: { from: dev.hwid, to: newHwid },
  });
  return getDevices(card.id).map(({ hwid, bound_at, last_login_at, last_ip, login_count }) => ({
    hwid,
    bound_at,
    last_login_at,
    last_ip,
    login_count,
  }));
}
