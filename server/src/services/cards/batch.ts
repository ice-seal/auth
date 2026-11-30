/** 卡密批量操作（管理员与代理共用） */
import { run, addLog, getApp, getCard, type CardRow, type Operator, SYSTEM_OP } from '../../db.js';
import { ApiError, E } from '../../errors.js';
import { kickCard } from '../../session.js';
import * as cs from '../card-state.js';
import { afterUnban } from './checks.js';
import { opTag, agentMayUndo, freezeCard, unfreezeCard } from './freeze.js';

// ---------- 卡密批量操作（管理员与代理共用） ----------

export type CardAction =
  | 'ban'
  | 'unban'
  | 'unbind'
  | 'delete'
  | 'add_time'
  | 'set_note'
  | 'reset'
  | 'set_devices'
  | 'freeze'
  | 'unfreeze'
  | 'add_unbinds'
  | 'add_points';

export function batchCardAction(
  keys: string[],
  action: CardAction,
  opts: {
    hours?: number;
    note?: string;
    max_devices?: number;
    ban_until?: number | null;
    unbinds?: number;
    points?: number;
    freeze?: boolean;
    filter?: (card: CardRow) => boolean;
    operator?: Operator;
    ip?: string;
  },
): number {
  let affected = 0;
  let firstDone: CardRow | undefined;
  const now = Date.now();
  // 同一张卡在列表里出现两次只处理一次（否则补时、加解绑次数会加两遍）
  for (const key of new Set(keys)) {
    const card = getCard(key);
    if (!card) continue;
    if (opts.filter && !opts.filter(card)) continue;
    switch (action) {
      case 'ban': {
        // 已封禁的卡只有「有权解封它的人」才能再封（否则代理对管理员 / 客户端上报的封禁再封一次改成自己的、带到期，就等于解封）
        if (card.status === 'banned' && !agentMayUndo(opts.operator, card.banned_by)) continue;
        // 勾选「解封补时间」→ 先冻结（已激活的计时卡才有意义），解封时自动解冻；已冻结的卡保持原冻结
        // 对已封禁的卡再封（改到期 / 改原因）时保留原来的 ban_freeze，否则解封时不会自动解冻
        let banFreeze = card.status === 'banned' ? card.ban_freeze : 0;
        if (
          opts.freeze &&
          card.status === 'active' &&
          !card.frozen_by &&
          card.expire_at !== null &&
          freezeCard(card, 'card', now, opTag(opts.operator))
        )
          banFreeze = 1;
        run(
          `UPDATE cards SET status='banned', ban_until=?, banned_by=?, ban_reason=?, ban_freeze=? WHERE id=?`,
          opts.ban_until ?? null,
          opTag(opts.operator),
          (opts.note ?? '').trim() || null,
          banFreeze,
          card.id,
        );
        kickCard(card.card_key, E.CARD_BANNED);
        break;
      }
      case 'unban':
        if (card.status !== 'banned') continue;
        // 代理不能解除管理员（或非自己子树的代理）做的封禁
        if (!agentMayUndo(opts.operator, card.banned_by)) continue;
        run(
          `UPDATE cards SET status=?, ban_until=NULL, banned_by=NULL, ban_reason=NULL WHERE id=?`,
          card.activated_at ? 'active' : 'unused',
          card.id,
        );
        card.status = card.activated_at ? 'active' : 'unused';
        afterUnban(card, now);
        break;
      case 'unbind':
        run(`DELETE FROM card_devices WHERE card_id=?`, card.id);
        kickCard(card.card_key, E.KICKED);
        break;
      case 'delete':
        run(`DELETE FROM cards WHERE id=?`, card.id);
        kickCard(card.card_key, E.CARD_NOT_FOUND);
        break;
      case 'add_time': {
        if (typeof opts.hours !== 'number' || Number.isNaN(opts.hours)) throw new ApiError(E.BAD_REQUEST, '缺少 hours');
        const delta = Math.round(opts.hours * 3600 * 1000);
        // 改哪个字段、改成多少由 card-state 决定（冻结中加到剩余时长上；未使用的改时长；已激活的计时卡从较晚者起加）
        const patch = cs.addTimePatch(card, delta, now);
        if (!patch) continue; // 永久卡：不动，也不计入处理数量
        run(`UPDATE cards SET ${patch.field} = ? WHERE id=?`, patch.value, card.id);
        break;
      }
      case 'set_note':
        run(`UPDATE cards SET note=? WHERE id=?`, opts.note ?? '', card.id);
        break;
      case 'set_devices': {
        const n = opts.max_devices;
        if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > 100)
          throw new ApiError(E.BAD_REQUEST, 'max_devices 必须为 1-100');
        run(`UPDATE cards SET max_devices=? WHERE id=?`, n, card.id);
        break;
      }
      case 'add_unbinds': {
        // 按卡增减解绑次数（叠加在应用上限上；应用不限次数时无意义但仍记录）
        if (!Number.isInteger(opts.unbinds) || opts.unbinds === 0) throw new ApiError(E.BAD_REQUEST, '缺少 unbinds');
        run(`UPDATE cards SET extra_unbinds = extra_unbinds + ? WHERE id=?`, opts.unbinds, card.id);
        break;
      }
      case 'add_points': {
        // 给计点卡补点 / 扣点（不低于 0）。不计点的卡不动，也不计入处理数量
        if (!Number.isInteger(opts.points) || opts.points === 0) throw new ApiError(E.BAD_REQUEST, '缺少 points');
        if (card.points === null) continue;
        const next = Math.max(0, card.points + (opts.points as number));
        // 补进去的算进总点数（重置时恢复到它）；扣掉的不减总点数
        run(
          'UPDATE cards SET points = ?, points_total = COALESCE(points_total, 0) + ? WHERE id = ?',
          next,
          Math.max(0, opts.points as number),
          card.id,
        );
        break;
      }
      case 'freeze':
        if (!freezeCard(card, 'card', now, opTag(opts.operator))) continue;
        break;
      case 'unfreeze': {
        // 代理只能解冻单卡冻结，且必须是自己（或下级）冻结的；应用冻结、管理员冻结只能由管理员解
        if (opts.operator?.type === 'agent' && card.frozen_by !== 'card') continue;
        if (!agentMayUndo(opts.operator, card.frozen_op)) continue;
        const app = getApp(card.app_id);
        if (!app || !unfreezeCard(card, app, now)) continue;
        break;
      }
      case 'reset':
        run(
          `UPDATE cards SET status='unused', activated_at=NULL, expire_at=NULL, unbind_count=0, frozen_by=NULL, frozen_at=NULL, frozen_remaining_ms=NULL, frozen_op=NULL, ban_until=NULL, banned_by=NULL, ban_reason=NULL, ban_freeze=0, period_idx=NULL, period_free_used=0, points=points_total WHERE id=?`,
          card.id,
        ); // 周期免费解绑计数一起清；点数恢复到总点数
        run('DELETE FROM card_data WHERE card_id=? AND locked=0', card.id); // 客户端写的卡密数据一起清（后台锁定的留着）
        run(`DELETE FROM card_devices WHERE card_id=?`, card.id);
        kickCard(card.card_key, E.KICKED);
        break;
    }
    affected++;
    firstDone ??= card;
  }
  // 日志挂在第一张真正处理了的卡上，不能取 keys[0]：它不一定通过了归属过滤，
  // 代理拿一张别人的卡号来试，那张卡的日志里会多出一条带他备注的记录，他自己的日志里还能看到这张卡属于哪个应用
  addLog('cards_batch', {
    ip: opts.ip,
    operator: opts.operator ?? SYSTEM_OP,
    appId: firstDone?.app_id ?? null,
    cardKey: keys.length === 1 && firstDone ? firstDone.card_key : null,
    detail: {
      action,
      count: affected,
      hours: opts.hours,
      max_devices: opts.max_devices,
      unbinds: opts.unbinds,
      points: opts.points,
      freeze: opts.freeze || undefined,
      ban_until: opts.ban_until ?? undefined,
      note: opts.note || undefined,
      keys: keys.slice(0, 20),
    },
  });
  return affected;
}
