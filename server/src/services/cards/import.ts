/** 导入卡密（从别的验证系统迁移已发出去的卡） */
import crypto from 'node:crypto';
import { db, run, all, addLog, getApp, getCard, type CardTypeRow, type Operator } from '../../db.js';
import { ApiError, E } from '../../errors.js';
import { LIMITS } from '../../limits.js';

export const IMPORT_KEY_RE = new RegExp(
  `^[A-Z0-9][A-Z0-9\\-_]{${LIMITS.cards.importKeyMin - 1},${LIMITS.cards.importKeyMax - 1}}$`,
);

export interface ImportCardItem {
  card_key: string;
  /** 卡种名（本应用内），缺省用 default_card_type_id */
  card_type?: string;
  /** 激活时间（ms）；与 expire_at 都缺省时按未使用导入 */
  activated_at?: number | null;
  /** 到期时间（ms）；null = 永久；缺省 = activated_at + 卡种时长 */
  expire_at?: number | null;
  /** 已绑定的机器码，导入后该机器可直接登录 */
  hwid?: string;
  note?: string;
}

export interface ImportResult {
  batch_id: string;
  imported: number;
  activated: number;
  skipped: { index: number; card_key: string; reason: string }[];
}

export function importCards(opts: {
  appId: string;
  items: ImportCardItem[];
  defaultCardTypeId?: number;
  note?: string;
  operator: Operator;
  ip: string;
}): ImportResult {
  const app = getApp(opts.appId);
  if (!app) throw new ApiError(E.BAD_REQUEST, '应用不存在');
  const types = all<CardTypeRow>('SELECT * FROM card_types WHERE app_id = ?', opts.appId);
  const byName = new Map(types.map((t) => [t.name, t]));
  const defType = opts.defaultCardTypeId !== undefined ? types.find((t) => t.id === opts.defaultCardTypeId) : undefined;
  if (opts.defaultCardTypeId !== undefined && !defType)
    throw new ApiError(E.BAD_REQUEST, '默认卡种不存在或不属于该应用');
  const batchId = 'imp' + crypto.randomBytes(5).toString('hex');
  const now = Date.now();
  const result: ImportResult = { batch_id: batchId, imported: 0, activated: 0, skipped: [] };
  const seen = new Set<string>();
  const insert = db.prepare(
    `INSERT INTO cards (app_id, card_key, card_type, card_type_id, duration_seconds, status, activated_at, expire_at, note, batch_id, owner_agent_id, cost, max_devices, points, points_total, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?)`,
  );
  const insertDev = db.prepare(
    'INSERT INTO card_devices (card_id, hwid, bound_at, last_login_at, last_ip, login_count) VALUES (?,?,?,?,?,0)',
  );
  opts.items.forEach((it, index) => {
    const key = String(it.card_key ?? '')
      .trim()
      .toUpperCase();
    const skip = (reason: string) => result.skipped.push({ index, card_key: key || String(it.card_key ?? ''), reason });
    if (!IMPORT_KEY_RE.test(key))
      return skip(`卡号格式不对（${LIMITS.cards.importKeyMin}-${LIMITS.cards.importKeyMax} 位字母数字 - _）`);
    if (seen.has(key)) return skip('本次导入里重复');
    seen.add(key);
    if (getCard(key)) return skip('系统里已有这张卡');
    const typeName = (it.card_type ?? '').trim();
    const ct = typeName ? byName.get(typeName) : defType;
    if (!ct) return skip(typeName ? `卡种「${typeName}」不存在，先到卡种管理创建` : '没有卡种，也没选默认卡种');
    const hasAct = it.activated_at !== undefined && it.activated_at !== null;
    const hasExp = it.expire_at !== undefined;
    let status: 'unused' | 'active' = 'unused';
    let activatedAt: number | null = null;
    let expireAt: number | null = null;
    if (hasAct || hasExp) {
      status = 'active';
      activatedAt = hasAct ? Number(it.activated_at) : now;
      if (!Number.isFinite(activatedAt) || activatedAt <= 0) return skip('激活时间无效');
      if (hasExp) {
        expireAt = it.expire_at === null ? null : Number(it.expire_at);
        if (expireAt !== null && (!Number.isFinite(expireAt) || expireAt <= 0)) return skip('到期时间无效');
      } else {
        expireAt = ct.duration_seconds === null ? null : activatedAt + ct.duration_seconds * 1000;
      }
    }
    const r = insert.run(
      opts.appId,
      key,
      ct.name,
      ct.id,
      ct.duration_seconds,
      status,
      activatedAt,
      expireAt,
      (it.note ?? opts.note ?? '').slice(0, 200),
      batchId,
      Math.max(1, ct.max_devices || 1),
      ct.points > 0 ? ct.points : null,
      ct.points > 0 ? ct.points : null,
      now,
    );
    // 应用正冻结着（迁移时常这么做）就把已激活的卡也记成应用冻结，解冻时和别的卡一样补回时间。
    // 不带冻结标记的话：冻结期间登录不了，时间却照常流逝，解冻时又轮不到它们
    if (status === 'active' && app.frozen_at !== null) {
      run(
        `UPDATE cards SET frozen_by='app', frozen_at=?, frozen_remaining_ms=?, frozen_op='app' WHERE id=?`,
        now,
        expireAt === null ? null : Math.max(0, expireAt - now),
        Number(r.lastInsertRowid),
      );
    }
    const hwid = (it.hwid ?? '').trim();
    if (status === 'active' && hwid)
      insertDev.run(Number(r.lastInsertRowid), hwid.slice(0, 256), activatedAt ?? now, activatedAt ?? now, '');
    result.imported++;
    if (status === 'active') result.activated++;
  });
  addLog('admin_cards_import', {
    appId: opts.appId,
    ip: opts.ip,
    operator: opts.operator,
    detail: {
      batch_id: batchId,
      imported: result.imported,
      activated: result.activated,
      skipped: result.skipped.length,
    },
  });
  return result;
}
