/** 登录、心跳、查询都要用的检查：应用可用、卡可用、到期封禁自动解除、剩余时间、设备 */
import {
  run,
  one,
  all,
  count,
  transaction,
  getApp,
  getCard,
  type AppRow,
  type CardRow,
  type CardDeviceRow,
} from '../../db.js';
import { ApiError, E } from '../../errors.js';
import * as cs from '../card-state.js';
import { freezeCard, unfreezeCard } from './freeze.js';

export const compareVersion = cs.compareVersion;

export function updateInfo(app: AppRow) {
  return {
    latest_version: app.latest_version,
    force: !!app.force_update,
    url: app.update_url,
    notes: app.update_notes,
    md5: app.update_md5,
  };
}

export function assertAppUsable(app: AppRow): void {
  if (app.status === 'disabled') throw new ApiError(E.APP_DISABLED);
  if (app.status === 'maintenance') throw new ApiError(E.APP_MAINTENANCE, app.maintenance_msg || undefined);
  if (app.frozen_at !== null) throw new ApiError(E.FROZEN, '应用已冻结，解冻后剩余时长将恢复');
}

/** 有期限封禁已到期 → 自动解封（同时清除来源与备注）；返回是否解封了 */
export function liftExpiredBan(card: CardRow, now = Date.now()): boolean {
  if (!cs.banLapsed(card, now)) return false;
  // 解封与随后的解冻放在一个事务里：心跳、查询、定时清理这几条路径都会走到这里，拆成几条各自提交的写的话，
  // 中途出错会留下「已解封但还冻结着」的卡，之后没有任何东西会再去解冻它
  transaction(() => {
    run(
      `UPDATE cards SET status = CASE WHEN activated_at IS NULL THEN 'unused' ELSE 'active' END, ban_until = NULL, banned_by = NULL, ban_reason = NULL WHERE id = ?`,
      card.id,
    );
    card.status = card.activated_at ? 'active' : 'unused';
    card.ban_until = null;
    card.banned_by = null;
    card.ban_reason = null;
    afterUnban(card, now);
  });
  return true;
}

/**
 * 解封之后的收尾：应用正处于冻结中时，已激活的计时卡转为应用冻结（否则冻结期间它会继续计时）；
 * 应用已解冻、而该卡因封禁中被应用解冻跳过时，现在补做解冻。
 */
export function afterUnban(card: CardRow, now: number): void {
  // 封禁时勾选了「解封补时间」→ 解封即解冻（应用仍冻结时由 unfreezeCard 转为应用冻结）
  if (card.ban_freeze) {
    run('UPDATE cards SET ban_freeze = 0 WHERE id = ?', card.id);
    card.ban_freeze = 0;
    const appRow = getApp(card.app_id);
    if (appRow && card.frozen_by === 'card' && unfreezeCard(card, appRow, now)) {
      const fresh = getCard(card.card_key);
      if (fresh) {
        card.frozen_by = fresh.frozen_by;
        card.expire_at = fresh.expire_at;
      }
    }
  }
  if (card.status !== 'active') return;
  const app = getApp(card.app_id);
  if (!app) return;
  if (app.frozen_at !== null) {
    if (!card.frozen_by && card.expire_at !== null && freezeCard(card, 'app', now)) card.frozen_by = 'app';
  } else if (card.frozen_by === 'app') {
    unfreezeCard(card, app, now);
  }
  // 调用方（assertCardAlive / queryCard）接着就用这个对象判断，必须与库里一致
  const fresh = getCard(card.card_key);
  if (fresh) Object.assign(card, fresh);
}

export function assertCardAlive(card: CardRow, now = Date.now()): void {
  if (card.status === 'banned' && !liftExpiredBan(card, now)) {
    throw new ApiError(
      E.CARD_BANNED,
      card.ban_until
        ? `卡密已被封禁，至 ${new Date(card.ban_until).toLocaleString('zh-CN', { hour12: false })}`
        : undefined,
    );
  }
  const deny = cs.denyCode(card, now);
  if (deny === E.FROZEN) throw new ApiError(E.FROZEN, '卡密已冻结，解冻后剩余时长将恢复');
  if (deny !== null) throw new ApiError(deny);
}

export function remainingSeconds(card: CardRow, now = Date.now()): number | null {
  return cs.remainingSeconds(card, now);
}

export function deviceCount(cardId: number): number {
  return count('SELECT COUNT(*) AS c FROM card_devices WHERE card_id = ?', cardId);
}

export function findDevice(cardId: number, hwid: string): CardDeviceRow | undefined {
  return one<CardDeviceRow>('SELECT * FROM card_devices WHERE card_id = ? AND hwid = ?', cardId, hwid);
}

/** 定时任务：到期的有期限封禁自动解封 */
export function sweepBans(now = Date.now()): number {
  let n = 0;
  for (const c of all<CardRow>(
    `SELECT * FROM cards WHERE status = 'banned' AND ban_until IS NOT NULL AND ban_until <= ?`,
    now,
  ))
    if (liftExpiredBan(c, now)) n++;
  return n;
}
