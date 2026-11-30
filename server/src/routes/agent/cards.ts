/** 代理的卡密：制卡、列表、操作记录、批量操作、解绑 / 换绑、导出（只能动自己子树里的卡） */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { LIMITS } from '../../limits.js';
import { all, transaction, getAgent, getCard, addLog } from '../../db.js';
import {
  batchCardAction,
  queryCards,
  parseCardQuery,
  exportCardKeys,
  unbindDevice,
  rebindDevice,
  cardLogs,
  type CardAction,
} from '../../services/cards.js';
import { requireCap, isInSubtree } from '../../services/agents.js';
import { exportFilterSummary } from '../admin/shared.js';
import { agentMakeCards, subtreeWhere, cardOwnedBySubtree } from '../../services/agents.js';
import { pathOf, queryOf } from '../request.js';
import { ok, fail, parseOr400, paging, handle, opOf } from './shared.js';

export async function cardsAgentRoutes(priv: FastifyInstance): Promise<void> {
  priv.post('/agent/api/cards/make', async (req, reply) => {
    const p = parseOr400(
      reply,
      z.object({
        app_id: z.string().min(1),
        card_type_id: z.number().int().positive(),
        count: z.number().int().min(1).max(LIMITS.cards.agentGenerateMax),
        note: z.string().max(LIMITS.cards.noteMax).default(''),
      }),
      req.body,
    );
    if (!p) return;
    return handle(reply, () => ok(agentMakeCards(req.agent!, p.app_id, p.card_type_id, p.count, p.note, req.ip)));
  });

  /** 代理端卡密筛选：范围 self/all，或指定生成者（必须在子树内）± 含其下级 */
  const agentCardQuery = (req: FastifyRequest, reply: FastifyReply) => {
    const q = queryOf(req);
    const me = req.agent!;
    let scope =
      q.scope === 'all'
        ? subtreeWhere(me, 'c.owner_agent_id')
        : { sql: 'c.owner_agent_id = ?', args: [me.id] as unknown[] };
    if (q.owner_agent_id) {
      const ownerId = parseInt(q.owner_agent_id, 10);
      const owner = getAgent(ownerId);
      if (!owner || !isInSubtree(me, ownerId)) {
        fail(reply, 404, '该代理不在您的下级范围内');
        return undefined;
      }
      scope =
        q.include_subs === '1'
          ? subtreeWhere(owner, 'c.owner_agent_id')
          : { sql: 'c.owner_agent_id = ?', args: [ownerId] };
    }
    return { ...parseCardQuery(q), extraWhere: scope.sql, extraArgs: scope.args };
  };

  priv.get('/agent/api/cards', async (req, reply) => {
    const cq = agentCardQuery(req, reply);
    if (!cq) return;
    return handle(reply, () => ok(queryCards({ ...cq, ...paging(queryOf(req)) })));
  });

  priv.get('/agent/api/cards/:key/logs', async (req, reply) => {
    const key = decodeURIComponent(pathOf(req).key).trim().toUpperCase();
    const card = getCard(key);
    if (!card || !cardOwnedBySubtree(req.agent!, card)) return fail(reply, 404, '卡密不存在');
    const { page, page_size } = paging(queryOf(req));
    const r = cardLogs(key, page, page_size);
    // 管理员、上级代理的账号名和来源 IP 都不暴露给代理
    const opIds = [
      ...new Set(
        r.items.filter((l) => l.operator_type === 'agent' && l.operator_id != null).map((l) => Number(l.operator_id)),
      ),
    ];
    const mine = new Set(
      opIds.length
        ? all<{ id: number }>(
            `SELECT id FROM agents WHERE id IN (${opIds.map(() => '?').join(',')}) AND path LIKE ?`,
            ...opIds,
            req.agent!.path + '%',
          ).map((x) => x.id)
        : [],
    );
    r.items = r.items.map((l) => {
      if (l.operator_type === 'admin') return { ...l, operator_id: null, operator_name: '平台', ip: null };
      if (l.operator_type === 'agent' && !mine.has(Number(l.operator_id)))
        return { ...l, operator_id: null, operator_name: '上级代理', ip: null };
      if (l.action === 'feedback' && typeof l.detail === 'string') {
        // 用户留言里的联系方式只给管理员看（留言本身代理看不到）
        try {
          const { contact: _contact, ...d } = JSON.parse(l.detail) as Record<string, unknown>;
          return { ...l, detail: JSON.stringify(d) };
        } catch {
          return { ...l, detail: null };
        }
      }
      return l;
    });
    return ok(r);
  });

  priv.post('/agent/api/cards/batch', async (req, reply) => {
    const p = parseOr400(
      reply,
      z.object({
        keys: z.array(z.string()).min(1).max(5000),
        action: z.enum(['ban', 'unban', 'unbind', 'set_note', 'freeze', 'unfreeze', 'delete', 'add_unbinds']),
        note: z.string().max(200).optional(),
        unbinds: z.number().int().min(-1000).max(1000).optional(),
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
    p.keys = p.keys.map((k) => k.trim().toUpperCase()); // 与管理端一致，粘贴来的小写卡号也能匹配
    const me = req.agent!;
    const capOf: Record<string, 'ban' | 'unbind' | 'freeze' | 'recycle' | null> = {
      ban: 'ban',
      unban: 'ban',
      unbind: 'unbind',
      add_unbinds: 'unbind',
      freeze: 'freeze',
      unfreeze: 'freeze',
      set_note: null,
      delete: 'recycle',
    };
    return handle(reply, () => {
      const cap = capOf[p.action];
      if (cap) requireCap(me, cap);
      if (p.action === 'ban' && p.freeze) requireCap(me, 'freeze'); // 封禁补时间 = 封禁 + 冻结
      return ok({
        affected: transaction(() =>
          batchCardAction(p.keys, p.action as CardAction, {
            note: p.note,
            unbinds: p.unbinds,
            freeze: p.action === 'ban' ? p.freeze : undefined,
            ban_until: p.ban_until ?? null,
            operator: opOf(req),
            ip: req.ip,
            filter: (c) => cardOwnedBySubtree(me, c) && (p.action !== 'delete' || c.status === 'unused'),
          }),
        ),
      });
    });
  });

  priv.post('/agent/api/cards/unbind-device', async (req, reply) => {
    const p = parseOr400(reply, z.object({ card_key: z.string().min(1), hwid: z.string().min(1) }), req.body);
    if (!p) return;
    const card = getCard(p.card_key.trim().toUpperCase());
    if (!card || !cardOwnedBySubtree(req.agent!, card)) return fail(reply, 404, '卡密不存在');
    return handle(reply, () => {
      requireCap(req.agent!, 'unbind');
      return ok({ device_count: unbindDevice(card, p.hwid, opOf(req), req.ip) });
    });
  });

  priv.post('/agent/api/cards/rebind', async (req, reply) => {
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
    if (!card || !cardOwnedBySubtree(req.agent!, card)) return fail(reply, 404, '卡密不存在');
    return handle(reply, () => {
      requireCap(req.agent!, 'unbind');
      return ok({ devices: rebindDevice(card, p.old_hwid ?? null, p.new_hwid, opOf(req), req.ip) });
    });
  });

  priv.get('/agent/api/cards/export', async (req, reply) => {
    const cq = agentCardQuery(req, reply);
    if (!cq) return;
    const q = queryOf(req);
    reply.header('Content-Type', 'text/plain; charset=utf-8');
    reply.header(
      'Content-Disposition',
      `attachment; filename="cards_${(q.batch_id || q.app_id || 'all').replace(/[^A-Za-z0-9_-]/g, '')}.txt"`,
    );
    const keys = exportCardKeys(cq);
    // 批量导出卡号留一条记录
    addLog('cards_export', {
      ip: req.ip,
      operator: opOf(req),
      targetAgentId: req.agent!.id,
      appId: q.app_id && q.app_id !== '*' ? q.app_id : undefined,
      detail: { count: keys.length, filters: exportFilterSummary(queryOf(req)) },
    });
    return keys.join('\r\n');
  });
}
