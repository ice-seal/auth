/** 代理：列表、层级、授权、统计、余额流水（任何管理员角色） */
import type { FastifyInstance } from 'fastify';
import { all, count, getAgent, likeArg, type BalanceLogRow, type AgentRow } from '../../../db.js';
import { agentTree, agentOrderBy } from '../../../services/agents.js';
import { agentPublic, getPerms, agentStatsForAdmin } from '../../../services/agents.js';
import { ok, fail, paging, handle } from '../shared.js';
import { idParam, queryOf } from '../../request.js';

export async function agentsReadRoutes(priv: FastifyInstance): Promise<void> {
  priv.get('/admin/api/agents', async (req, reply) => {
    const q = queryOf(req);
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.q) {
      where.push(`(username LIKE ? ESCAPE '\\' OR nickname LIKE ? ESCAPE '\\')`);
      args.push(likeArg(q.q), likeArg(q.q));
    }
    if (q.status) {
      where.push('status = ?');
      args.push(q.status);
    } else where.push(`status != 'deleted'`);
    if (q.parent_id !== undefined && q.parent_id !== '') {
      const pid = parseInt(q.parent_id, 10);
      if (pid === 0) where.push('parent_id IS NULL');
      else {
        where.push('parent_id = ?');
        args.push(pid);
      }
    }
    const sql = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const { page, page_size } = paging(q);
    return handle(reply, () => {
      const orderBy = agentOrderBy(q); // 排序
      const total = count(`SELECT COUNT(*) AS c FROM agents${sql}`, ...args);
      const items = all<AgentRow>(
        `SELECT * FROM agents${sql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
        ...args,
        page_size,
        (page - 1) * page_size,
      ).map(agentPublic);
      return ok({ total, page, page_size, items });
    });
  });

  priv.get('/admin/api/agents/tree', async () => ok(agentTree(null)));

  priv.get('/admin/api/agents/:id/perms', async (req, reply) => {
    const a = getAgent(idParam(req));
    if (!a) return fail(reply, 404, '代理不存在');
    return ok(getPerms(a.id));
  });

  priv.get('/admin/api/agents/:id/stats', async (req, reply) => {
    const a = getAgent(idParam(req));
    if (!a) return fail(reply, 404, '代理不存在');
    return ok(agentStatsForAdmin(a, queryOf(req).tz_offset));
  });

  priv.get('/admin/api/balance-logs', async (req) => {
    const q = queryOf(req);
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.agent_id) {
      where.push('b.agent_id = ?');
      args.push(parseInt(q.agent_id, 10));
    }
    if (q.type) {
      where.push('b.type = ?');
      args.push(q.type);
    }
    const sql = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const { page, page_size } = paging(q);
    const total = count(`SELECT COUNT(*) AS c FROM balance_logs b${sql}`, ...args);
    const items = all<BalanceLogRow & { agent_name: string }>(
      `SELECT b.*, a.username AS agent_name FROM balance_logs b JOIN agents a ON a.id = b.agent_id${sql} ORDER BY b.id DESC LIMIT ? OFFSET ?`,
      ...args,
      page_size,
      (page - 1) * page_size,
    );
    return ok({ total, page, page_size, items });
  });
}
