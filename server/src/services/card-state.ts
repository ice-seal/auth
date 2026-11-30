/**
 * 卡的状态判断与时间计算。
 *
 * 这里全是纯函数：只看传进来的字段和 now，不读数据库、不读时钟、不踢会话。封禁 / 冻结 / 应用冻结 / 补时 / 解绑
 * 这些规则散在各个接口里的话，每次检查都要把组合重新推演一遍；所以「一张卡此刻算什么状态、还剩多久、
 * 某个操作之后时间怎么变」集中在这一个文件，test/unit/card-state.test.ts 把组合逐个钉住。
 *
 * 带副作用的部分（写库、踢会话、解封后与应用冻结的联动）仍在 cards.ts，它们调用这里的函数来算数。
 */
import { E } from '../errors.js';
import type { CardRow, CardTypeRow } from '../db.js';

/**
 * 比较版本号 a 与 b：返回 <0, 0, >0。按 . - + 分段，每段取其中第一串数字来比，缺的段和没有数字的段当 0。
 * 不能用 parseInt：段首不是数字就当 0，于是 v2.0.0 的主版本是 0，比 1.5.0 还「低」——
 * 客户端上报 v2.0.0、后台最低版本填 1.5.0 时所有人都收到 1008。
 */
export function compareVersion(a: string, b: string): number {
  const seg = (x: string): number => Number(/\d+/.exec(x)?.[0] ?? 0);
  const pa = a.split(/[.\-+]/).map(seg);
  const pb = b.split(/[.\-+]/).map(seg);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** 有期限封禁是否已经到点（到点后下一次访问这张卡时自动解封） */
export function banLapsed(card: Pick<CardRow, 'status' | 'ban_until'>, now: number): boolean {
  return card.status === 'banned' && card.ban_until !== null && card.ban_until <= now;
}

/**
 * 这张卡现在能不能登录 / 保持在线：返回拒绝的错误码，null = 可以。
 * 判断顺序就是优先级：封禁 > 冻结 > 到期。封禁已到点的卡，调用方要先解封（liftExpiredBan）再来问。
 */
export function denyCode(card: Pick<CardRow, 'status' | 'frozen_by' | 'expire_at'>, now: number): number | null {
  if (card.status === 'banned') return E.CARD_BANNED;
  if (card.frozen_by) return E.FROZEN;
  if (card.expire_at !== null && card.expire_at <= now) return E.CARD_EXPIRED;
  return null;
}

/** 按到期时间算的剩余秒数；永久卡（expire_at 为空）返回 null */
export function remainingSeconds(card: Pick<CardRow, 'expire_at'>, now: number): number | null {
  if (card.expire_at === null) return null;
  return Math.max(0, Math.floor((card.expire_at - now) / 1000));
}

export type DisplayStatus = 'unused' | 'active' | 'banned' | 'frozen' | 'expired';

/**
 * 给人看的状态（客户端 query 接口与后台列表同一口径）：
 * 封禁优先；没封禁但被冻结（含未使用的卡）是冻结；已激活的卡在应用冻结期间也是冻结；已激活且过了到期时间是已到期。
 */
export function displayStatus(
  card: Pick<CardRow, 'status' | 'frozen_by' | 'expire_at'>,
  appFrozen: boolean,
  now: number,
): DisplayStatus {
  if (card.status === 'banned') return 'banned';
  if (card.frozen_by) return 'frozen';
  if (card.status === 'active') {
    if (appFrozen) return 'frozen';
    if (card.expire_at !== null && card.expire_at <= now) return 'expired';
  }
  return card.status;
}

/** 给人看的剩余秒数：冻结中按冻结那一刻存下的剩余时长（时间不走），否则按到期时间 */
export function displayRemainingSeconds(
  card: Pick<CardRow, 'frozen_by' | 'frozen_remaining_ms' | 'expire_at'>,
  now: number,
): number | null {
  if (card.frozen_by && card.frozen_remaining_ms !== null)
    return Math.max(0, Math.floor(card.frozen_remaining_ms / 1000));
  return remainingSeconds(card, now);
}

/** 首次激活后的到期时间：永久卡种（时长为空）为 null */
export function expireAtOnActivate(durationSeconds: number | null, now: number): number | null {
  return durationSeconds === null ? null : now + durationSeconds * 1000;
}

/** 冻结时要存下的剩余毫秒：只有已激活的计时卡在走时间；未使用的卡、永久卡没有可存的（null） */
export function remainingMsToFreeze(card: Pick<CardRow, 'status' | 'expire_at'>, now: number): number | null {
  return card.status === 'active' && card.expire_at !== null ? Math.max(0, card.expire_at - now) : null;
}

/** 解冻后的到期时间：现在 + 冻结时存下的剩余；冻结时没有可存的（未使用 / 永久）就保持原样 */
export function expireAtAfterUnfreeze(
  card: Pick<CardRow, 'frozen_remaining_ms' | 'expire_at'>,
  now: number,
): number | null {
  return card.frozen_remaining_ms !== null ? now + card.frozen_remaining_ms : card.expire_at;
}

export type AddTimePatch =
  | { field: 'frozen_remaining_ms'; value: number }
  | { field: 'duration_seconds'; value: number }
  | { field: 'expire_at'; value: number }
  | null;

/**
 * 补时（deltaMs 可为负）改哪个字段、改成多少：
 * - 冻结中且存了剩余时长：加到剩余时长上（不低于 0），解冻时一并恢复；
 * - 未使用的卡：改激活后的时长（不低于 0）；永久的（时长为空）不动；
 * - 已激活的永久卡：不动；
 * - 已激活的计时卡：从「到期时间与现在中较晚的」起加（已到期的卡补时 = 从现在起再给这么久）。
 */
export function addTimePatch(
  card: Pick<CardRow, 'status' | 'frozen_by' | 'frozen_remaining_ms' | 'expire_at' | 'duration_seconds'>,
  deltaMs: number,
  now: number,
): AddTimePatch {
  if (card.frozen_by && card.frozen_remaining_ms !== null)
    return { field: 'frozen_remaining_ms', value: Math.max(0, card.frozen_remaining_ms + deltaMs) };
  if (card.status === 'unused') {
    if (card.duration_seconds === null) return null;
    return { field: 'duration_seconds', value: Math.max(0, card.duration_seconds + Math.round(deltaMs / 1000)) };
  }
  // 已激活的永久卡不动，不能和未使用的卡走同一个分支：时长字段不为空的永久卡（以前续费成永久的、导入时写了永久的）
  // 会被改掉激活时长——当时看不出来，以后重置这张卡时才冒出来
  if (card.expire_at === null) return null;
  return { field: 'expire_at', value: Math.max(card.expire_at, now) + deltaMs };
}

/** 该卡的有效解绑上限 = 应用上限 + 单卡追加（不低于 0）；应用不限（-1）时仍不限 */
export function effectiveMaxUnbinds(appMaxUnbinds: number, extraUnbinds: number | null | undefined): number {
  if (appMaxUnbinds < 0) return -1;
  return Math.max(0, appMaxUnbinds + (extraUnbinds ?? 0));
}

export interface UnbindPlan {
  /** 这次是否用掉一次周期免费额度（不计次、不扣时） */
  free: boolean;
  /** 用完这次之后，本周期还剩几次免费 */
  freeLeft: number;
  /** 要写回卡上的周期序号与本周期已用的免费次数 */
  periodIdx: number | null;
  periodUsed: number;
  /** 次数用完了（不是免费的那种，且已到上限）：调用方应拒绝 */
  overLimit: boolean;
  /** 解绑后的到期时间（非免费解绑按应用设置扣时；永久卡不扣） */
  expireAt: number | null;
}

/**
 * 自助解绑一次会发生什么（周期免费解绑 + 次数上限 + 扣时）：
 * 从激活起每 free_unbind_period_days 天一个周期，每周期前 free_unbinds 次免费；免费的不计次、不扣时。
 * 不免费时，已用次数到了上限（limit ≥ 0）就拒绝；否则计一次，并按 deductHours 从到期时间里扣。
 */
export function planUnbind(
  card: Pick<CardRow, 'activated_at' | 'period_idx' | 'period_free_used' | 'unbind_count' | 'expire_at'>,
  cardType: Pick<CardTypeRow, 'free_unbinds' | 'free_unbind_period_days'> | undefined,
  limit: number,
  deductHours: number,
  now: number,
): UnbindPlan {
  let free = false;
  let freeLeft = 0;
  let periodIdx: number | null = card.period_idx;
  let periodUsed = card.period_free_used;
  if (cardType && cardType.free_unbinds > 0 && cardType.free_unbind_period_days > 0 && card.activated_at !== null) {
    const idx = Math.floor((now - card.activated_at) / (cardType.free_unbind_period_days * 86400_000));
    const used = card.period_idx === idx ? card.period_free_used : 0;
    periodIdx = idx;
    if (used < cardType.free_unbinds) {
      free = true;
      periodUsed = used + 1;
    } else periodUsed = used;
    freeLeft = Math.max(0, cardType.free_unbinds - periodUsed);
  }
  const overLimit = !free && limit >= 0 && card.unbind_count >= limit;
  let expireAt = card.expire_at;
  if (!free && expireAt !== null && deductHours > 0) expireAt = expireAt - Math.floor(deductHours * 3600 * 1000);
  return { free, freeLeft, periodIdx, periodUsed, overLimit, expireAt };
}
