/** 卡种与卡密：卡种增删改、生成、导入、批量补时、卡密数据（admin 及以上） */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { LIMITS } from '../../../limits.js';
import { run, transaction, getApp, getCard, getCardType, addLog } from '../../../db.js';
import { generateCards, importCards, bulkAddTime, parseKeyList } from '../../../services/cards.js';
import { adminSetCardData, adminDeleteCardData, DATA_KEY_RE } from '../../../services/card-extras.js';
import { ok, fail, parseOr400, opOf, handle, cardTypeSchema } from '../shared.js';
import { idParam, pathOf } from '../../request.js';

export async function cardsWriteRoutes(priv: FastifyInstance): Promise<void> {
  // 卡种
  priv.post('/admin/api/card-types', async (req, reply) => {
    const p = parseOr400(reply, cardTypeSchema, req.body);
    if (!p) return;
    if (!getApp(p.app_id)) return fail(reply, 404, '应用不存在');
    const r = run(
      'INSERT INTO card_types (app_id, name, duration_seconds, price, agent_allowed, enabled, sort, max_devices, prefix, free_unbinds, free_unbind_period_days, points, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      p.app_id,
      p.name,
      p.duration_seconds,
      p.price,
      p.agent_allowed ? 1 : 0,
      p.enabled ? 1 : 0,
      p.sort,
      p.max_devices,
      p.prefix,
      p.free_unbinds,
      p.free_unbind_period_days,
      p.points,
      Date.now(),
    );
    addLog('admin_card_type_create', { appId: p.app_id, ip: req.ip, operator: opOf(req), detail: p });
    return ok(getCardType(Number(r.lastInsertRowid)));
  });

  priv.put('/admin/api/card-types/:id', async (req, reply) => {
    const id = idParam(req);
    const ct = getCardType(id);
    if (!ct) return fail(reply, 404, '卡种不存在');
    const p = parseOr400(reply, cardTypeSchema.omit({ app_id: true }), req.body);
    if (!p) return;
    run(
      'UPDATE card_types SET name=?, duration_seconds=?, price=?, agent_allowed=?, enabled=?, sort=?, max_devices=?, prefix=?, free_unbinds=?, free_unbind_period_days=?, points=? WHERE id=?',
      p.name,
      p.duration_seconds,
      p.price,
      p.agent_allowed ? 1 : 0,
      p.enabled ? 1 : 0,
      p.sort,
      p.max_devices,
      p.prefix,
      p.free_unbinds,
      p.free_unbind_period_days,
      p.points,
      id,
    );
    addLog('admin_card_type_update', { appId: ct.app_id, ip: req.ip, operator: opOf(req), detail: { id, ...p } });
    return ok(getCardType(id));
  });

  priv.delete('/admin/api/card-types/:id', async (req, reply) => {
    const id = idParam(req);
    const ct = getCardType(id);
    if (!ct) return fail(reply, 404, '卡种不存在');
    run('DELETE FROM card_types WHERE id = ?', id);
    addLog('admin_card_type_delete', {
      appId: ct.app_id,
      ip: req.ip,
      operator: opOf(req),
      detail: { id, name: ct.name },
    });
    return ok();
  });

  // 卡密生成
  priv.post('/admin/api/cards/generate', async (req, reply) => {
    const p = parseOr400(
      reply,
      z.object({
        app_id: z.string().min(1),
        card_type_id: z.number().int().positive(),
        count: z.number().int().min(1).max(LIMITS.cards.generateMax),
        note: z.string().max(LIMITS.cards.noteMax).default(''),
      }),
      req.body,
    );
    if (!p) return;
    const ct = getCardType(p.card_type_id);
    if (!ct || ct.app_id !== p.app_id) return fail(reply, 400, '卡种不存在或不属于该应用');
    return handle(reply, () => {
      const r = transaction(() => generateCards({ appId: p.app_id, cardType: ct, count: p.count, note: p.note }));
      addLog('admin_cards_generate', {
        appId: p.app_id,
        ip: req.ip,
        operator: opOf(req),
        detail: { count: p.count, card_type: ct.name, batch_id: r.batchId },
      });
      return ok({ batch_id: r.batchId, keys: r.keys });
    });
  });

  // 导入卡密（从别的验证系统迁移已发出去的卡；也可导入未使用的卡号）
  priv.post('/admin/api/cards/import', { bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    // 5000 行约 1 MB，全局 512 KB 不够
    const p = parseOr400(
      reply,
      z.object({
        app_id: z.string().min(1),
        default_card_type_id: z.number().int().positive().optional(),
        note: z.string().max(200).optional(),
        items: z
          .array(
            z.object({
              card_key: z.string().min(1).max(128),
              card_type: z.string().max(50).optional(),
              activated_at: z.number().int().nullable().optional(),
              expire_at: z.number().int().nullable().optional(),
              hwid: z.string().max(256).optional(),
              note: z.string().max(200).optional(),
            }),
          )
          .min(1)
          .max(5000),
      }),
      req.body,
    );
    if (!p) return;
    if (!getApp(p.app_id)) return fail(reply, 404, '应用不存在');
    return handle(reply, () =>
      ok(
        transaction(() =>
          importCards({
            appId: p.app_id,
            items: p.items,
            defaultCardTypeId: p.default_card_type_id,
            note: p.note,
            operator: opOf(req),
            ip: req.ip,
          }),
        ),
      ),
    );
  });

  // 批量补时：按卡种 / 该应用全部未到期 / 粘贴的卡密列表
  priv.post('/admin/api/cards/add-time', async (req, reply) => {
    const p = parseOr400(
      reply,
      z.object({
        app_id: z.string().min(1),
        scope: z.enum(['type', 'active', 'keys']),
        hours: z
          .number()
          .finite()
          .min(-LIMITS.cards.addTimeHoursAbsMax)
          .max(LIMITS.cards.addTimeHoursAbsMax)
          .refine((v) => v !== 0, '时长不能为 0'),
        card_type_id: z.number().int().positive().optional(),
        keys: z.union([z.array(z.string()).max(5000), z.string().max(200_000)]).optional(),
        include_expired: z.boolean().default(false),
      }),
      req.body,
    );
    if (!p) return;
    if (!getApp(p.app_id)) return fail(reply, 404, '应用不存在');
    const keys =
      p.keys === undefined
        ? undefined
        : Array.isArray(p.keys)
          ? parseKeyList(p.keys.join('\n'), 5000)
          : parseKeyList(p.keys, 5000);
    return handle(reply, () =>
      ok(
        transaction(() =>
          bulkAddTime({
            appId: p.app_id,
            scope: p.scope,
            hours: p.hours,
            cardTypeId: p.card_type_id,
            keys,
            includeExpired: p.include_expired,
            operator: opOf(req),
            ip: req.ip,
          }),
        ),
      ),
    );
  });

  // 卡密数据——后台给某张卡写一项（默认锁定：客户端只读）、删一项
  priv.put('/admin/api/cards/:key/data', async (req, reply) => {
    const card = getCard(decodeURIComponent(pathOf(req).key).trim().toUpperCase());
    if (!card) return fail(reply, 404, '卡密不存在');
    const p = parseOr400(
      reply,
      z.object({
        key: z.string().regex(DATA_KEY_RE, '键为字母、数字、下划线、点、横线，最长 64'),
        value: z.string().max(LIMITS.cardData.valueMax),
        locked: z.boolean().default(true),
      }),
      req.body,
    );
    if (!p) return;
    const row = adminSetCardData(card.id, p.key, p.value, p.locked);
    addLog('admin_card_data_set', {
      appId: card.app_id,
      cardKey: card.card_key,
      ip: req.ip,
      operator: opOf(req),
      detail: { key: p.key, locked: p.locked },
    });
    return ok({ key: row.key, value: row.value, locked: !!row.locked, updated_at: row.updated_at });
  });
  priv.delete('/admin/api/cards/:key/data/:dataKey', async (req, reply) => {
    const { key, dataKey } = pathOf(req);
    const card = getCard(decodeURIComponent(key).trim().toUpperCase());
    if (!card) return fail(reply, 404, '卡密不存在');
    if (!adminDeleteCardData(card.id, decodeURIComponent(dataKey))) return fail(reply, 404, '这一项不存在');
    addLog('admin_card_data_delete', {
      appId: card.app_id,
      cardKey: card.card_key,
      ip: req.ip,
      operator: opOf(req),
      detail: { key: dataKey },
    });
    return ok();
  });
}
