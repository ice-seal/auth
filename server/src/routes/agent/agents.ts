/** 下级代理：列表、新建、修改、删除、重设密码、转账、回收卡、授权 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, transaction, addLog, type AgentRow } from '../../db.js';
import { requireCap, recycleUnusedCards, agentTree, agentOrderBy, deleteAgent } from '../../services/agents.js';
import { permsLogDetail } from '../admin/shared.js';
import { ALL_CAPS } from '../../db.js';
import {
  agentPublic,
  subtreeWhere,
  getPerms,
  setPerms,
  createAgent,
  updateAgent,
  resetAgentPassword,
  transferBalance,
} from '../../services/agents.js';
import { ApiError, E } from '../../errors.js';
import { queryOf } from '../request.js';
import { ok, parseOr400, handle, opOf, nullableTs, directSub } from './shared.js';

export async function subAgentsAgentRoutes(priv: FastifyInstance): Promise<void> {
  // ---- 下级代理 ----
  priv.get('/agent/api/agents', async (req, reply) => {
    const q = queryOf(req);
    if (q.scope === 'all') {
      // 全部下级（不含自己），按层级与 id 排序，便于前端做树或缩进展示
      const sub = subtreeWhere(req.agent!, 'id');
      return ok(
        all<AgentRow>(
          `SELECT * FROM agents WHERE ${sub.sql} AND id != ? AND status != 'deleted' ORDER BY level, id`,
          ...sub.args,
          req.agent!.id,
        ).map(agentPublic),
      );
    }
    return handle(reply, () =>
      ok(
        all<AgentRow>(
          `SELECT * FROM agents WHERE parent_id = ? AND status != 'deleted' ORDER BY ${agentOrderBy(q)}`,
          req.agent!.id,
        ).map(agentPublic),
      ),
    );
  });

  /** 全部下级的树（不含自己） */
  priv.get('/agent/api/agents/tree', async (req) => ok(agentTree(req.agent!)));

  /** 删除直属下级（软删除，规则同管理端：已冻结、无下级、余额为 0）；管理员冻结的下级只能由管理员删除 */
  priv.delete('/agent/api/agents/:id', async (req, reply) => {
    const sub = directSub(req, reply);
    if (!sub) return;
    return handle(reply, () => {
      requireCap(req.agent!, 'sub_agents');
      if (sub.frozen_op === 'admin') throw new ApiError(E.BAD_REQUEST, '该代理由管理员冻结，只能由管理员删除');
      deleteAgent(sub, opOf(req), req.ip);
      return ok();
    });
  });

  priv.post('/agent/api/agents', async (req, reply) => {
    const p = parseOr400(
      reply,
      z.object({
        username: z.string().regex(/^[A-Za-z0-9_]{3,32}$/, '用户名为 3-32 位字母数字下划线'),
        password: z.string().min(6).max(128),
        nickname: z.string().max(50).default(''),
        max_sub_agents: z.number().int().min(0).max(10000).default(0),
        initial_balance: z.number().int().min(0).max(1_000_000_00).optional(),
        expire_at: nullableTs,
        note: z.string().max(500).default(''),
        caps: z.array(z.enum(ALL_CAPS)).optional(),
        perms: z
          .array(z.object({ card_type_id: z.number().int().positive(), price: z.number().int().min(0).nullable() }))
          .max(1000)
          .optional(),
      }),
      req.body,
    );
    if (!p) return;
    return handle(reply, () => {
      requireCap(req.agent!, 'sub_agents');
      return ok(
        agentPublic(
          transaction(() => createAgent({ ...p, parent: req.agent!, expire_at: p.expire_at }, opOf(req), req.ip)),
        ),
      );
    });
  });

  priv.put('/agent/api/agents/:id', async (req, reply) => {
    const sub = directSub(req, reply);
    if (!sub) return;
    const p = parseOr400(
      reply,
      z.object({
        nickname: z.string().max(50).optional(),
        max_sub_agents: z.number().int().min(0).max(10000).optional(),
        expire_at: z.number().int().nullable().optional(),
        note: z.string().max(500).optional(),
        status: z.enum(['enabled', 'frozen']).optional(),
        caps: z.array(z.enum(ALL_CAPS)).optional(),
      }),
      req.body,
    );
    if (!p) return;
    return handle(reply, () => {
      requireCap(req.agent!, 'sub_agents');
      return ok(agentPublic(updateAgent(sub, p, opOf(req), req.agent!, req.ip)));
    });
  });

  priv.post('/agent/api/agents/:id/password', async (req, reply) => {
    const sub = directSub(req, reply);
    if (!sub) return;
    const p = parseOr400(reply, z.object({ password: z.string().min(6).max(128) }), req.body);
    if (!p) return;
    return handle(reply, () => {
      requireCap(req.agent!, 'sub_agents');
      resetAgentPassword(sub, p.password, opOf(req), req.ip);
      return ok();
    });
  });

  priv.post('/agent/api/agents/:id/transfer', async (req, reply) => {
    const sub = directSub(req, reply);
    if (!sub) return;
    const p = parseOr400(
      reply,
      z.object({ amount: z.number().int(), note: z.string().max(200).default('') }),
      req.body,
    );
    if (!p) return;
    return handle(reply, () => {
      requireCap(req.agent!, 'sub_agents');
      return ok(transferBalance(req.agent!, sub, p.amount, p.note, req.ip));
    });
  });

  priv.post('/agent/api/agents/:id/recycle-cards', async (req, reply) => {
    const sub = directSub(req, reply);
    if (!sub) return;
    return handle(reply, () => {
      requireCap(req.agent!, 'recycle');
      return ok({ deleted: recycleUnusedCards(sub, opOf(req), req.ip) });
    });
  });

  priv.get('/agent/api/agents/:id/perms', async (req, reply) => {
    const sub = directSub(req, reply);
    if (!sub) return;
    return ok(getPerms(sub.id));
  });

  priv.put('/agent/api/agents/:id/perms', async (req, reply) => {
    const sub = directSub(req, reply);
    if (!sub) return;
    const p = parseOr400(
      reply,
      z
        .array(
          z.object({
            card_type_id: z.number().int().positive(),
            price: z.number().int().min(0).nullable(),
          }),
        )
        .max(1000),
      req.body,
    );
    if (!p) return;
    return handle(reply, () => {
      requireCap(req.agent!, 'sub_agents');
      setPerms(sub, p, req.agent!);
      addLog('agent_perms', {
        ip: req.ip,
        operator: opOf(req),
        targetAgentId: sub.id,
        detail: { count: p.length, perms: permsLogDetail(p) },
      });
      return ok(getPerms(sub.id));
    });
  });
}
