/** 代理自己：资料、公告、改密码、概览、可制卡的应用、余额流水 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  run,
  all,
  count,
  hashPassword,
  verifyPassword,
  addLog,
  getActiveAgentNotices,
  type BalanceLogRow,
} from '../../db.js';
import { signToken } from '../../auth.js';
import { NO_ALLOW_LIST } from '../../ratelimit.js';
import { agentPublic, agentApps, agentDashboard } from '../../services/agents.js';
import { queryOf } from '../request.js';
import { ok, fail, parseOr400, paging, opOf } from './shared.js';

export async function accountAgentRoutes(priv: FastifyInstance): Promise<void> {
  // note 是管理员 / 上级写给自己看的备注，不返回给代理本人
  priv.get('/agent/api/me', async (req) => {
    const { note: _note, ...me } = agentPublic(req.agent!);
    return ok(me);
  });
  // 代理端公告（当前有效的）
  priv.get('/agent/api/notices', async () => ok(getActiveAgentNotices()));

  // 单独限速（验一次密码是几十毫秒的同步 scrypt，任何代理都能调），成功和失败都留操作日志
  priv.post(
    '/agent/api/password',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute', ...NO_ALLOW_LIST } } },
    async (req, reply) => {
      const p = parseOr400(
        reply,
        z.object({ old_password: z.string().max(128), new_password: z.string().min(6).max(128) }),
        req.body,
      );
      if (!p) return;
      if (!verifyPassword(p.old_password, req.agent!.pass_hash)) {
        addLog('agent_password_fail', { ip: req.ip, operator: opOf(req), targetAgentId: req.agent!.id });
        return fail(reply, 400, '原密码错误');
      }
      run(
        'UPDATE agents SET pass_hash = ?, pass_changed_at = ? WHERE id = ?',
        hashPassword(p.new_password),
        Date.now(),
        req.agent!.id,
      );
      addLog('agent_password', { ip: req.ip, operator: opOf(req), targetAgentId: req.agent!.id });
      return ok({ token: signToken({ kind: 'agent', uid: req.agent!.id, username: req.agent!.username }) });
    },
  );

  priv.get('/agent/api/stats', async (req) => ok(agentDashboard(req.agent!, queryOf(req).tz_offset)));
  priv.get('/agent/api/apps', async (req) => ok(agentApps(req.agent!)));

  priv.get('/agent/api/balance-logs', async (req) => {
    const q = queryOf(req);
    const { page, page_size } = paging(q);
    const total = count('SELECT COUNT(*) AS c FROM balance_logs WHERE agent_id = ?', req.agent!.id);
    // 管理员的账号名不暴露给代理，统一显示为「平台」
    const items = all<BalanceLogRow>(
      'SELECT * FROM balance_logs WHERE agent_id = ? ORDER BY id DESC LIMIT ? OFFSET ?',
      req.agent!.id,
      page_size,
      (page - 1) * page_size,
    ).map((r) => ({
      ...r,
      agent_name: req.agent!.username,
      operator_id: r.operator_type === 'admin' ? null : r.operator_id,
      operator_name: r.operator_type === 'admin' ? '平台' : r.operator_name,
    }));
    return ok({ total, page, page_size, items });
  });
}
