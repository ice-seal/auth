/** 生成卡密 */
import crypto from 'node:crypto';
import { db, getCard, type CardTypeRow } from '../../db.js';
import { randomCardKey } from '../../crypto.js';
import { ApiError, E } from '../../errors.js';

export interface GenerateOptions {
  appId: string;
  cardType: CardTypeRow;
  count: number;
  note?: string;
  ownerAgentId?: number | null;
  /** 每张卡的成本（分），代理制卡时记录 */
  cost?: number;
}

/** 生成卡密（不负责扣费与事务，由调用方包裹） */
export function generateCards(opts: GenerateOptions): { batchId: string; keys: string[] } {
  if (opts.cardType.app_id !== opts.appId) throw new ApiError(E.BAD_REQUEST, '卡种不属于该应用');
  const count = Math.min(Math.max(1, Math.floor(opts.count)), 5000);
  const batchId = crypto.randomBytes(6).toString('hex');
  const now = Date.now();
  const insert = db.prepare(
    `INSERT INTO cards (app_id, card_key, card_type, card_type_id, duration_seconds, note, batch_id, owner_agent_id, cost, max_devices, points, points_total, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const keys: string[] = [];
  const pts = opts.cardType.points > 0 ? opts.cardType.points : null; // 计点卡种的卡带点数，其余为 NULL（不计点）
  for (let i = 0; i < count; i++) {
    // 前缀来自卡种
    let key = randomCardKey(opts.cardType.prefix ?? '');
    for (let tries = 0; getCard(key) && tries < 5; tries++) key = randomCardKey(opts.cardType.prefix ?? '');
    insert.run(
      opts.appId,
      key,
      opts.cardType.name,
      opts.cardType.id,
      opts.cardType.duration_seconds,
      opts.note ?? '',
      batchId,
      opts.ownerAgentId ?? null,
      opts.cost ?? 0,
      Math.max(1, opts.cardType.max_devices || 1),
      pts,
      pts,
      now,
    );
    keys.push(key);
  }
  return { batchId, keys };
}
