/** 冻结 / 解冻：单卡与整个应用，以及谁能撤销谁的封禁和冻结 */
import { run, one, all, addLog, getApp, type AppRow, type CardRow, type Operator } from '../../db.js';
import { ApiError, E } from '../../errors.js';
import { kickCard, kickApp } from '../../session.js';
import * as cs from '../card-state.js';

// ---------- 冻结 / 解冻 ----------

/** 冻结单张卡：记录剩余时长并踢下线。已冻结的卡不重复处理，返回 false。 */
/** 操作来源标记：'admin' | 'agent:<id>' | 'app'，用于限制代理只能撤销自己（及下级）做的封禁 / 冻结 */
export function opTag(operator?: Operator): string {
  if (!operator) return 'admin';
  return operator.type === 'agent' ? `agent:${operator.id ?? 0}` : 'admin';
}

/** 代理能否撤销某个来源的封禁 / 冻结：来源为空（历史数据）或来源代理在自己子树内才可以 */
export function agentMayUndo(operator: Operator | undefined, origin: string | null): boolean {
  if (!operator || operator.type !== 'agent') return true;
  if (!origin) return true;
  if (!origin.startsWith('agent:')) return false;
  const originId = Number(origin.slice(6));
  if (!Number.isFinite(originId)) return false;
  return !!one(
    "SELECT 1 AS x FROM agents me JOIN agents o ON o.path LIKE me.path || '%' WHERE me.id = ? AND o.id = ?",
    operator.id ?? 0,
    originId,
  );
}

export function freezeCard(card: CardRow, by: 'card' | 'app', now = Date.now(), op = 'admin'): boolean {
  if (card.status === 'banned') return false;
  if (card.frozen_by) {
    // 管理员对代理冻结的卡再冻结一次即接管（和再封禁、再冻结代理账号的规则一致）——
    // 冻结时记下的剩余时长不动，只把来源改成管理员，之后代理不能再解冻。直接返回的话，代理随后一解冻就绕过了管理员
    if (by === 'card' && card.frozen_by === 'card' && op === 'admin' && card.frozen_op !== 'admin') {
      run('UPDATE cards SET frozen_op=? WHERE id=?', 'admin', card.id);
      return true;
    }
    return false;
  }
  const remaining = cs.remainingMsToFreeze(card, now);
  run(
    'UPDATE cards SET frozen_by=?, frozen_at=?, frozen_remaining_ms=?, frozen_op=? WHERE id=?',
    by,
    now,
    remaining,
    by === 'app' ? 'app' : op,
    card.id,
  );
  kickCard(card.card_key, E.FROZEN);
  return true;
}

/**
 * 解冻单张卡：恢复「现在 + 冻结时剩余」。
 * 若所属应用仍处于冻结中，则转为应用冻结（保留剩余时长），待应用解冻时统一恢复。
 */
export function unfreezeCard(card: CardRow, app: AppRow, now = Date.now()): boolean {
  if (!card.frozen_by) return false;
  if (card.status === 'banned') return false; // 封禁中不解冻（否则封禁期间计时在跑），解封时再恢复
  if (app.frozen_at !== null) {
    if (card.frozen_by !== 'app') run(`UPDATE cards SET frozen_by='app' WHERE id=?`, card.id);
    return true;
  }
  const expireAt = cs.expireAtAfterUnfreeze(card, now);
  run(
    'UPDATE cards SET frozen_by=NULL, frozen_at=NULL, frozen_remaining_ms=NULL, frozen_op=NULL, expire_at=? WHERE id=?',
    expireAt,
    card.id,
  );
  return true;
}

export function freezeApp(
  app: AppRow,
  operator: Operator,
  note = '',
  ip?: string,
): { cards: number; sessions: number } {
  if (app.frozen_at !== null) throw new ApiError(E.BAD_REQUEST, '应用已处于冻结状态');
  const now = Date.now();
  run('UPDATE apps SET frozen_at = ? WHERE app_id = ?', now, app.app_id);
  let n = 0;
  for (const c of all<CardRow>(
    `SELECT * FROM cards WHERE app_id = ? AND status = 'active' AND frozen_by IS NULL`,
    app.app_id,
  )) {
    if (freezeCard(c, 'app', now)) n++;
  }
  const sessions = kickApp(app.app_id, E.FROZEN);
  addLog('app_freeze', { appId: app.app_id, ip, operator, detail: { cards: n, sessions, note } });
  return { cards: n, sessions };
}

export function unfreezeApp(app: AppRow, operator: Operator, ip?: string): { cards: number } {
  if (app.frozen_at === null) throw new ApiError(E.BAD_REQUEST, '应用未冻结');
  const now = Date.now();
  run('UPDATE apps SET frozen_at = NULL WHERE app_id = ?', app.app_id);
  const fresh = getApp(app.app_id)!;
  let n = 0;
  for (const c of all<CardRow>(`SELECT * FROM cards WHERE app_id = ? AND frozen_by = 'app'`, app.app_id)) {
    if (unfreezeCard(c, fresh, now)) n++;
  }
  // 冻结期间试用不计时：把冻结时仍在试用中的记录顺延
  run(
    'UPDATE trials SET expire_at = expire_at + ? WHERE app_id = ? AND expire_at > ?',
    now - app.frozen_at,
    app.app_id,
    app.frozen_at,
  );
  addLog('app_unfreeze', { appId: app.app_id, ip, operator, detail: { cards: n, frozen_ms: now - app.frozen_at } });
  return { cards: n };
}
