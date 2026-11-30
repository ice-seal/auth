/** 卡种与卡密：列表、导出、卡密数据，以及只读角色也能做的封禁 / 解绑 / 换绑（任何管理员角色） */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { LIMITS } from '../../../limits.js';
import { all, count, transaction, getCard, getAgent, addLog, type CardTypeRow } from '../../../db.js';
import {
  batchCardAction,
  queryCards,
  parseCardQuery,
  exportCardKeys,
  unbindDevice,
  rebindDevice,
  type CardAction,
} from '../../../services/cards.js';
import { subtreeWhere } from '../../../services/agents.js';
import { listCardData } from '../../../services/card-extras.js';
import { ok, fail, parseOr400, paging, opOf, handle, exportFilterSummary } from '../shared.js';
import { pathOf, queryOf } from '../../request.js';

export async function cardsReadRoutes(priv: FastifyInstance): Promise<void> {
  priv.get('/admin/api/card-types', async (req) => {
    const q = queryOf(req);
    const rows = q.app_id
      ? all<CardTypeRow>('SELECT * FROM card_types WHERE app_id = ? ORDER BY sort, id', q.app_id)
      : all<CardTypeRow>('SELECT * FROM card_types ORDER BY app_id, sort, id');
    return ok(
      rows.map((r) => ({
        ...r,
        agent_allowed: !!r.agent_allowed,
        enabled: !!r.enabled,
        cards_count: count('SELECT COUNT(*) AS c FROM cards WHERE card_type_id = ?', r.id),
      })),
    );
  });

  /** 管理端卡密筛选：生成者（-1 = 仅管理员）、含下级 */
  const adminCardQuery = (q: Record<string, string | undefined>) => {
    const cq = parseCardQuery(q);
    const owner =
      q.owner_agent_id !== undefined && q.owner_agent_id !== '' ? parseInt(q.owner_agent_id, 10) : undefined;
    if (owner !== undefined && !Number.isNaN(owner)) {
      const a = owner > 0 ? getAgent(owner) : undefined;
      if (q.include_subs === '1' && a) {
        const sub = subtreeWhere(a, 'c.owner_agent_id');
        cq.extraWhere = sub.sql;
        cq.extraArgs = sub.args;
      } else cq.owner_agent_id = owner;
    }
    return cq;
  };

  priv.get('/admin/api/cards', async (req, reply) => {
    const q = queryOf(req);
    return handle(reply, () => ok(queryCards({ ...adminCardQuery(q), ...paging(q) })));
  });

  /**
   * 同样的查询 / 导出，条件放在请求体里。
   * 后台「粘贴卡密」最多 1000 个卡号，放在 GET 的地址里有 2 万多字节：Node 的请求头上限是 16 KB、Nginx 默认的请求行上限是 8 KB，
   * 直连大约 650 个、经过 Nginx 大约 330 个时就报 431 / 414。前端带了 keys 时改走这两个接口，别的情况照旧用 GET。
   */
  const bodyQuery = (reply: FastifyReply, body: unknown): Record<string, string | undefined> | null => {
    const p = parseOr400(
      reply,
      z.record(z.string().max(32), z.union([z.string().max(64_000), z.number()]).optional()),
      body ?? {},
    );
    if (!p) return null;
    const q: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== '') q[k] = String(v);
    return q;
  };
  priv.post('/admin/api/cards/search', async (req, reply) => {
    const q = bodyQuery(reply, req.body);
    if (!q) return;
    return handle(reply, () => ok(queryCards({ ...adminCardQuery(q), ...paging(q) })));
  });
  const sendExport = (req: FastifyRequest, reply: FastifyReply, q: Record<string, string | undefined>) => {
    const keys = exportCardKeys(adminCardQuery(q));
    // 批量导出卡号留一条记录（谁、导了多少、按什么条件）：只读角色也能导出，不记就查不到是谁导走的
    addLog('cards_export', {
      ip: req.ip,
      operator: opOf(req),
      appId: q.app_id && q.app_id !== '*' ? q.app_id : undefined,
      detail: { count: keys.length, filters: exportFilterSummary(q) },
    });
    reply.header('Content-Type', 'text/plain; charset=utf-8');
    reply.header(
      'Content-Disposition',
      `attachment; filename="cards_${(q.batch_id || q.app_id || 'all').replace(/[^A-Za-z0-9_-]/g, '')}.txt"`,
    );
    return keys.join('\r\n');
  };
  priv.get('/admin/api/cards/export', async (req, reply) => sendExport(req, reply, queryOf(req)));
  priv.post('/admin/api/cards/export', async (req, reply) => {
    const q = bodyQuery(reply, req.body);
    if (!q) return;
    return sendExport(req, reply, q);
  });

  // 某张卡的卡密数据（任何管理员可看）
  priv.get('/admin/api/cards/:key/data', async (req, reply) => {
    const card = getCard(decodeURIComponent(pathOf(req).key).trim().toUpperCase());
    if (!card) return fail(reply, 404, '卡密不存在');
    return ok(
      listCardData(card.id).map((r) => ({ key: r.key, value: r.value, locked: !!r.locked, updated_at: r.updated_at })),
    );
  });

  // ---- viewer 也可用的有限操作 ----
  priv.post('/admin/api/cards/batch', async (req, reply) => {
    const p = parseOr400(
      reply,
      z.object({
        keys: z.array(z.string()).min(1).max(5000),
        action: z.enum([
          'ban',
          'unban',
          'unbind',
          'delete',
          'add_time',
          'set_note',
          'reset',
          'set_devices',
          'freeze',
          'unfreeze',
          'add_unbinds',
          'add_points',
        ]),
        hours: z
          .number()
          .finite()
          .min(-LIMITS.cards.addTimeHoursAbsMax)
          .max(LIMITS.cards.addTimeHoursAbsMax)
          .optional(),
        note: z.string().max(LIMITS.cards.noteMax).optional(),
        max_devices: z.number().int().min(1).max(LIMITS.cardType.maxDevicesMax).optional(),
        unbinds: z.number().int().min(-1000).max(1000).optional(),
        points: z.number().int().min(-LIMITS.cards.addPointsAbsMax).max(LIMITS.cards.addPointsAbsMax).optional(), // add_points 用
        freeze: z.boolean().optional(),
        ban_until: z
          .number()
          .int()
          .nullable()
          .optional()
          .refine((v) => v == null || v > Date.now(), '封禁到期时间必须晚于现在'),
      }),
      req.body,
    );
    if (!p) return;
    if (req.admin!.role === 'viewer' && !['ban', 'unban', 'unbind', 'set_note'].includes(p.action))
      return fail(reply, 403, '无权限');
    // 「解封补时间」是封禁的同时冻结，viewer 没有冻结权限（代理端一直是这么限制的，这里漏了）
    if (req.admin!.role === 'viewer' && p.freeze)
      return fail(reply, 403, '无权限：只读角色封禁时不能勾选「解封补时间」');
    p.keys = p.keys.map((k) => k.trim().toUpperCase()); // 卡号入库即大写；粘贴来的可能是小写
    return handle(reply, () =>
      ok({
        affected: transaction(() =>
          batchCardAction(p.keys, p.action as CardAction, {
            hours: p.hours,
            note: p.note,
            max_devices: p.max_devices,
            unbinds: p.unbinds,
            points: p.points,
            freeze: p.freeze,
            ban_until: p.ban_until ?? null,
            operator: opOf(req),
            ip: req.ip,
          }),
        ),
      }),
    );
  });

  priv.post('/admin/api/cards/rebind', async (req, reply) => {
    if (req.admin!.role === 'viewer') return fail(reply, 403, '无权限');
    const p = parseOr400(
      reply,
      z.object({
        card_key: z.string().min(1),
        new_hwid: z.string().min(8).max(256),
        old_hwid: z.string().min(1).optional(),
      }),
      req.body,
    );
    if (!p) return;
    const card = getCard(p.card_key.trim().toUpperCase());
    if (!card) return fail(reply, 404, '卡密不存在');
    return handle(reply, () => ok({ devices: rebindDevice(card, p.old_hwid ?? null, p.new_hwid, opOf(req), req.ip) }));
  });

  priv.post('/admin/api/cards/unbind-device', async (req, reply) => {
    const p = parseOr400(reply, z.object({ card_key: z.string().min(1), hwid: z.string().min(1) }), req.body);
    if (!p) return;
    const card = getCard(p.card_key.trim().toUpperCase());
    if (!card) return fail(reply, 404, '卡密不存在');
    return handle(reply, () => ok({ device_count: unbindDevice(card, p.hwid, opOf(req), req.ip) }));
  });
}
