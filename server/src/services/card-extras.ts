/**
 * 计点与卡密数据。
 *
 * 计点卡：卡种带点数（card_types.points > 0），发卡时写到卡上（cards.points；NULL = 不计点的纯计时卡）。
 * 扣点有两个入口，规则相同：
 *   - 客户端的 consume 接口；
 *   - 云函数的「每次调用扣点」（cloud_functions.cost）——扣点发生在服务端，改客户端跳不过去，值钱的功能用这个。
 * 规则：只有计点卡扣点；计时卡照常通过、不扣；试用会话没有卡，凡是要扣点的一律拒绝（1029）——
 * 试用不要卡密、换个机器码就能再来一次，放行等于这个功能免费。
 * 点数扣到 0 之后已经在线的会话不会被踢（让扣到 0 的那一次操作做完），再登录时才拒绝。
 *
 * 卡密数据：每张卡自己的一组键值（保存用户的设置、给某张卡单独开功能）。客户端能读能写；
 * 后台写的条目默认「锁定」，客户端只读——「这张卡开没开某个功能」这类不能让客户端自己改。
 */
import { one, all, run, count, addLog, type CardRow, type CardDataRow } from '../db.js';
import { ApiError, E } from '../errors.js';
import { LIMITS } from '../limits.js';

export const DATA_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;

// ---------------------------------------------------------------- 计点

/**
 * 从计点卡上原子地扣 amount 点，返回剩余点数。点数不够时抛 1029，一点也不扣（错误的 data 里带当前剩余）。
 * 不计点的卡返回 null，什么也不做。
 */
export function chargePoints(card: Pick<CardRow, 'id' | 'points'>, amount: number): number | null {
  if (card.points === null) return null;
  const r = run('UPDATE cards SET points = points - ? WHERE id = ? AND points >= ?', amount, card.id, amount);
  const left = one<{ points: number | null }>('SELECT points FROM cards WHERE id = ?', card.id)?.points ?? 0;
  if (Number(r.changes) === 0)
    throw new ApiError(E.POINTS_EXHAUSTED, `点数不足（需要 ${amount}，剩余 ${left}）`, { points: left });
  return left;
}

/** 把扣掉的点数还回去（云函数执行出错时用） */
export function refundPoints(cardId: number, amount: number): void {
  run('UPDATE cards SET points = points + ? WHERE id = ? AND points IS NOT NULL', amount, cardId);
}

/** 客户端 consume 接口：扣点并记一条日志。返回剩余点数（不计点的卡为 null） */
export function consumePoints(card: CardRow, amount: number, reason: string, ip: string): { points: number | null } {
  const left = chargePoints(card, amount);
  if (left !== null) {
    addLog('points_consume', {
      appId: card.app_id,
      cardKey: card.card_key,
      ip,
      detail: { amount, left, reason: reason || undefined },
    });
  }
  return { points: left };
}

// ---------------------------------------------------------------- 卡密数据

export function listCardData(cardId: number): CardDataRow[] {
  return all<CardDataRow>('SELECT * FROM card_data WHERE card_id = ? ORDER BY key', cardId);
}

/** 这张卡的数据（键 → 值）；给了 keys 就只取这几个 */
export function getCardData(cardId: number, keys?: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of all<{ key: string; value: string }>('SELECT key, value FROM card_data WHERE card_id = ?', cardId)) {
    if (!keys || keys.includes(r.key)) out[r.key] = r.value;
  }
  return out;
}

/** 客户端写一项：锁定的条目不能改；新增时受每张卡的条数上限约束 */
export function clientSetCardData(cardId: number, key: string, value: string): void {
  const cur = one<CardDataRow>('SELECT * FROM card_data WHERE card_id = ? AND key = ?', cardId, key);
  if (cur?.locked) throw new ApiError(E.BAD_REQUEST, `「${key}」由后台设置，客户端不能修改`);
  if (!cur && count('SELECT COUNT(*) AS c FROM card_data WHERE card_id = ?', cardId) >= LIMITS.cardData.keysMax) {
    throw new ApiError(E.BAD_REQUEST, `卡密数据最多 ${LIMITS.cardData.keysMax} 项`);
  }
  run(
    `INSERT INTO card_data (card_id, key, value, locked, updated_at) VALUES (?,?,?,0,?)
       ON CONFLICT(card_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    cardId,
    key,
    value,
    Date.now(),
  );
}

/** 客户端删一项：锁定的条目不能删。返回是否真的删了 */
export function clientDeleteCardData(cardId: number, key: string): boolean {
  const cur = one<CardDataRow>('SELECT * FROM card_data WHERE card_id = ? AND key = ?', cardId, key);
  if (!cur) return false;
  if (cur.locked) throw new ApiError(E.BAD_REQUEST, `「${key}」由后台设置，客户端不能删除`);
  run('DELETE FROM card_data WHERE card_id = ? AND key = ?', cardId, key);
  return true;
}

/** 后台写一项（新增或覆盖），可同时设定是否锁定 */
export function adminSetCardData(cardId: number, key: string, value: string, locked: boolean): CardDataRow {
  run(
    `INSERT INTO card_data (card_id, key, value, locked, updated_at) VALUES (?,?,?,?,?)
       ON CONFLICT(card_id, key) DO UPDATE SET value = excluded.value, locked = excluded.locked, updated_at = excluded.updated_at`,
    cardId,
    key,
    value,
    locked ? 1 : 0,
    Date.now(),
  );
  return one<CardDataRow>('SELECT * FROM card_data WHERE card_id = ? AND key = ?', cardId, key)!;
}

export function adminDeleteCardData(cardId: number, key: string): boolean {
  return Number(run('DELETE FROM card_data WHERE card_id = ? AND key = ?', cardId, key).changes) > 0;
}
