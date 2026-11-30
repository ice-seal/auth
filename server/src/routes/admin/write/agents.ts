/** 代理：新建、修改、删除、回收卡、重设密码、调余额、授权（admin 及以上） */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { transaction, getAgent, addLog } from '../../../db.js';
import { deleteAgent, recycleUnusedCards } from '../../../services/agents.js';
import {
  agentPublic,
  getPerms,
  setPerms,
  createAgent,
  updateAgent,
  resetAgentPassword,
  adminAdjustBalance,
} from '../../../services/agents.js';
import {
  ok,
  fail,
  parseOr400,
  opOf,
  handle,
  permsSchema,
  permsLogDetail,
  agentCreateSchema,
  agentUpdateSchema,
} from '../shared.js';
import { idParam } from '../../request.js';

export async function agentsWriteRoutes(priv: FastifyInstance): Promise<void> {
  // 代理
  priv.post('/admin/api/agents', async (req, reply) => {
    const p = parseOr400(reply, agentCreateSchema, req.body);
    if (!p) return;
    const parent = p.parent_id ? getAgent(p.parent_id) : null;
    if (p.parent_id && !parent) return fail(reply, 404, '上级代理不存在');
    return handle(reply, () =>
      ok(
        agentPublic(
          transaction(() => createAgent({ ...p, parent: parent ?? null, expire_at: p.expire_at }, opOf(req), req.ip)),
        ),
      ),
    );
  });

  priv.put('/admin/api/agents/:id', async (req, reply) => {
    const a = getAgent(idParam(req));
    if (!a) return fail(reply, 404, '代理不存在');
    const p = parseOr400(reply, agentUpdateSchema, req.body);
    if (!p) return;
    return handle(reply, () => ok(agentPublic(updateAgent(a, p, opOf(req), null, req.ip))));
  });

  priv.delete('/admin/api/agents/:id', async (req, reply) => {
    const a = getAgent(idParam(req));
    if (!a) return fail(reply, 404, '代理不存在');
    return handle(reply, () => {
      deleteAgent(a, opOf(req), req.ip);
      return ok();
    });
  });

  priv.post('/admin/api/agents/:id/recycle-cards', async (req, reply) => {
    const a = getAgent(idParam(req));
    if (!a) return fail(reply, 404, '代理不存在');
    return handle(reply, () => ok({ deleted: recycleUnusedCards(a, opOf(req), req.ip) }));
  });

  priv.post('/admin/api/agents/:id/password', async (req, reply) => {
    const a = getAgent(idParam(req));
    if (!a) return fail(reply, 404, '代理不存在');
    const p = parseOr400(reply, z.object({ password: z.string().min(6).max(128) }), req.body);
    if (!p) return;
    return handle(reply, () => {
      resetAgentPassword(a, p.password, opOf(req), req.ip);
      return ok();
    }); // 已删除的代理按 400 回，不是 500
  });

  priv.post('/admin/api/agents/:id/balance', async (req, reply) => {
    const a = getAgent(idParam(req));
    if (!a) return fail(reply, 404, '代理不存在');
    const p = parseOr400(
      reply,
      z.object({
        amount: z.number().int().min(-1_000_000_00).max(1_000_000_00),
        note: z.string().max(200).default(''),
      }),
      req.body,
    );
    if (!p) return;
    return handle(reply, () => ok({ balance: adminAdjustBalance(a, p.amount, opOf(req), p.note, req.ip) }));
  });

  priv.put('/admin/api/agents/:id/perms', async (req, reply) => {
    const a = getAgent(idParam(req));
    if (!a) return fail(reply, 404, '代理不存在');
    const p = parseOr400(reply, permsSchema, req.body);
    if (!p) return;
    return handle(reply, () => {
      // 有上级的代理以其上级为界（只能是上级有的卡种、单价不低于上级），一级代理由管理员自由定价
      setPerms(a, p, a.parent_id ? (getAgent(a.parent_id) ?? null) : null);
      addLog('agent_perms', {
        ip: req.ip,
        operator: opOf(req),
        targetAgentId: a.id,
        detail: { count: p.length, perms: permsLogDetail(p) },
      });
      return ok(getPerms(a.id));
    });
  });
}
