/** 在线用户（自己子树的卡）与操作记录 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, count, getCard, addLog, type AgentRow } from '../../db.js';
import { requireCap, isInSubtree } from '../../services/agents.js';
import { kickSession, listOnlineSessions } from '../../session.js';
import { pathOf, queryOf } from '../request.js';
import { ok, fail, parseOr400, paging, handle, opOf } from './shared.js';

export async function sessionsAgentRoutes(priv: FastifyInstance): Promise<void> {
  // ---- 在线用户（自己子树的卡） ----
  const sessionOwned = (me: AgentRow, cardKey: string | null) => {
    if (!cardKey) return false;
    const c = getCard(cardKey);
    return !!c && c.owner_agent_id !== null && isInSubtree(me, c.owner_agent_id);
  };
  priv.get('/agent/api/sessions', async (req, reply) =>
    handle(reply, () => {
      requireCap(req.agent!, 'online');
      const q = queryOf(req);
      return ok(listOnlineSessions(q.app_id, q.q).filter((s) => !!s.cardKey && sessionOwned(req.agent!, s.cardKey)));
    }),
  );
  priv.post('/agent/api/sessions/kick', async (req, reply) => {
    const p = parseOr400(reply, z.object({ ids: z.array(z.string().min(1)).min(1).max(1000) }), req.body);
    if (!p) return;
    return handle(reply, () => {
      requireCap(req.agent!, 'online');
      const mine = new Set(
        listOnlineSessions()
          .filter((s) => !!s.cardKey && sessionOwned(req.agent!, s.cardKey))
          .map((s) => s.id),
      );
      let kicked = 0;
      for (const id of p.ids) if (mine.has(id) && kickSession(id)) kicked++;
      addLog('agent_kick', { ip: req.ip, operator: opOf(req), detail: { sessions: p.ids.length, kicked } });
      return ok({ kicked });
    });
  });
  priv.post('/agent/api/sessions/:id/kick', async (req, reply) =>
    handle(reply, () => {
      requireCap(req.agent!, 'online');
      const id = pathOf(req).id;
      const s = listOnlineSessions().find((x) => x.id === id);
      if (!s || !s.cardKey || !sessionOwned(req.agent!, s.cardKey)) return fail(reply, 404, '会话不存在');
      kickSession(id);
      addLog('agent_kick', { ip: req.ip, operator: opOf(req), cardKey: s.cardKey, detail: { session: id } });
      return ok();
    }),
  );

  // ---- 操作记录：只看自己的操作，或指定某个下级的操作；管理员的记录一律不出现 ----
  priv.get('/agent/api/logs', async (req, reply) => {
    const q = queryOf(req);
    const { page, page_size } = paging(q, 50);
    let target = req.agent!.id;
    if (q.agent_id) {
      const id = parseInt(q.agent_id, 10);
      if (!Number.isFinite(id) || !isInSubtree(req.agent!, id)) return fail(reply, 404, '该代理不在您的下级范围内');
      target = id;
    }
    const where = `operator_type = 'agent' AND operator_id = ?`;
    const total = count(`SELECT COUNT(*) AS c FROM logs WHERE ${where}`, target);
    const items = all(
      `SELECT * FROM logs WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      target,
      page_size,
      (page - 1) * page_size,
    );
    return ok({ total, page, page_size, items });
  });
}
