/** 批量补时（按卡种 / 全部未到期 / 粘贴卡密列表） */
import { all, addLog, getApp, type CardRow, type Operator } from '../../db.js';
import { ApiError, E } from '../../errors.js';
import { batchCardAction } from './batch.js';

// ---------- 批量补时（按卡种 / 全部未到期 / 粘贴卡密列表） ----------

export interface BulkAddTimeInput {
  appId: string;
  scope: 'type' | 'active' | 'keys';
  hours: number;
  cardTypeId?: number;
  keys?: string[];
  /** 已到期的卡也补（默认只补未到期的） */
  includeExpired?: boolean;
  operator: Operator;
  ip: string;
}

export function bulkAddTime(input: BulkAddTimeInput): { matched: number; affected: number } {
  if (!getApp(input.appId)) throw new ApiError(E.BAD_REQUEST, '应用不存在');
  let keys: string[];
  if (input.scope === 'keys') {
    keys = (input.keys ?? []).slice(0, 5000);
    if (keys.length === 0) throw new ApiError(E.BAD_REQUEST, '卡密列表为空');
  } else {
    const now = Date.now();
    const where = ['c.app_id = ?', `c.status = 'active'`];
    const args: unknown[] = [input.appId];
    if (input.scope === 'type') {
      if (input.cardTypeId === undefined) throw new ApiError(E.BAD_REQUEST, '缺少卡种');
      where.push('c.card_type_id = ?');
      args.push(input.cardTypeId);
    }
    // 永久卡补时没有意义；默认跳过已到期（冻结中按冻结时剩余判断）
    where.push('(c.expire_at IS NOT NULL OR c.frozen_remaining_ms IS NOT NULL)'); // 冻结中的永久卡（到期与冻结剩余都为空）也排除
    if (!input.includeExpired) {
      where.push(
        '((c.frozen_by IS NULL AND c.expire_at > ?) OR (c.frozen_by IS NOT NULL AND (c.frozen_remaining_ms IS NULL OR c.frozen_remaining_ms > 0)))',
      );
      args.push(now);
    }
    keys = all<{ card_key: string }>(`SELECT c.card_key FROM cards c WHERE ${where.join(' AND ')}`, ...args).map(
      (r) => r.card_key,
    );
  }
  // 粘贴列表与按卡种 / 全部用同一套筛选：只补已激活的计时卡，默认跳过已到期，永久卡与未使用的卡不动
  const now = Date.now();
  const eligible = (c: CardRow): boolean => {
    if (c.app_id !== input.appId || c.status !== 'active') return false;
    if (c.expire_at === null && c.frozen_remaining_ms === null) return false;
    if (input.includeExpired) return true;
    return c.frozen_by === null
      ? (c.expire_at as number) > now
      : c.frozen_remaining_ms === null || c.frozen_remaining_ms > 0;
  };
  const affected =
    keys.length === 0
      ? 0
      : batchCardAction(keys, 'add_time', {
          hours: input.hours,
          operator: input.operator,
          ip: input.ip,
          filter: eligible,
        });
  addLog('admin_cards_add_time', {
    appId: input.appId,
    ip: input.ip,
    operator: input.operator,
    detail: {
      scope: input.scope,
      hours: input.hours,
      card_type_id: input.cardTypeId,
      matched: keys.length,
      affected,
      include_expired: !!input.includeExpired,
    },
  });
  return { matched: keys.length, affected };
}
