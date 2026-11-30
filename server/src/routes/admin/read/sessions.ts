/** 在线会话、操作日志与导出、IP 归属地，以及踢下线（任何管理员角色） */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, count, addLog } from '../../../db.js';
import { lookupIps, geoEnabled } from '../../../services/geo.js';
import { kickSession, listOnlineSessions } from '../../../session.js';
import { ok, fail, parseOr400, paging, opOf, LOG_EXPORT_MAX } from '../shared.js';
import { pathOf, queryOf } from '../../request.js';

export async function sessionsReadRoutes(priv: FastifyInstance): Promise<void> {
  // IP 归属地（IP_GEO 未开启时 enabled=false、items 为空）
  priv.get('/admin/api/ip-geo', async (req) => {
    const q = queryOf(req);
    const ips = (q.ips ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 100);
    return ok({ enabled: geoEnabled(), items: ips.length ? await lookupIps(ips) : {} });
  });

  // ---- 在线会话 ----
  priv.get('/admin/api/sessions', async (req) => {
    const q = queryOf(req);
    return ok(listOnlineSessions(q.app_id, q.q));
  });

  const logsWhere = (q: Record<string, string | undefined>): { sql: string; args: unknown[] } => {
    const where: string[] = [];
    const args: unknown[] = [];
    // app_id=* 只看「没有应用」的日志（管理员 / 代理登录、账号与代理操作等），与黑名单接口的 * 同一个约定
    if (q.app_id === '*') where.push('app_id IS NULL');
    else if (q.app_id) {
      where.push('app_id = ?');
      args.push(q.app_id);
    }
    if (q.card_key) {
      where.push('card_key = ?');
      args.push(q.card_key);
    }
    if (q.action) {
      where.push('action = ?');
      args.push(q.action);
    }
    if (q.operator_type) {
      where.push('operator_type = ?');
      args.push(q.operator_type);
    }
    return { sql: where.length ? ' WHERE ' + where.join(' AND ') : '', args };
  };

  // 按同样的筛选条件导出 CSV（最新的在前，最多 LOG_EXPORT_MAX 行；响应头 X-Total-Count 是符合条件的总数）
  priv.get('/admin/api/logs/export', async (req, reply) => {
    const { sql, args } = logsWhere(queryOf(req));
    const total = count(`SELECT COUNT(*) AS c FROM logs${sql}`, ...args);
    const rows = all<{
      id: number;
      app_id: string | null;
      card_key: string | null;
      action: string;
      ip: string | null;
      detail: string | null;
      operator_type: string;
      operator_name: string;
      created_at: number;
    }>(
      `SELECT id, app_id, card_key, action, ip, detail, operator_type, operator_name, created_at FROM logs${sql} ORDER BY id DESC LIMIT ?`,
      ...args,
      LOG_EXPORT_MAX,
    );
    // 内容里有客户端可控的字段（机器码、版本号在 detail 里）：以 = + - @ 或制表符 / 回车开头的单元格前面加单引号，Excel 不会当公式执行
    const cell = (v: unknown): string => {
      const t = v == null ? '' : String(v);
      return `"${(/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""')}"`;
    };
    const pad = (n: number): string => String(n).padStart(2, '0');
    const time = (ms: number): string => {
      const d = new Date(ms);
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    };
    const lines = ['id,time,action,app_id,card_key,operator_type,operator,ip,detail'];
    for (const r of rows)
      lines.push(
        [r.id, time(r.created_at), r.action, r.app_id, r.card_key, r.operator_type, r.operator_name, r.ip, r.detail]
          .map(cell)
          .join(','),
      );
    const d = new Date();
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header(
        'Content-Disposition',
        `attachment; filename="authsys-logs-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.csv"`,
      )
      .header('X-Total-Count', total)
      .header('Cache-Control', 'no-store')
      .send('\uFEFF' + lines.join('\r\n') + '\r\n'); // BOM：Excel 按 UTF-8 打开
  });

  priv.get('/admin/api/logs', async (req) => {
    const q = queryOf(req);
    const { sql, args } = logsWhere(q);
    const { page, page_size } = paging(q, 50);
    const total = count(`SELECT COUNT(*) AS c FROM logs${sql}`, ...args);
    const items = all(
      `SELECT * FROM logs${sql} ORDER BY id DESC LIMIT ? OFFSET ?`,
      ...args,
      page_size,
      (page - 1) * page_size,
    );
    return ok({ total, page, page_size, items });
  });

  priv.post('/admin/api/sessions/kick', async (req, reply) => {
    if (req.admin!.role === 'viewer') return fail(reply, 403, '无权限');
    const p = parseOr400(reply, z.object({ ids: z.array(z.string().min(1)).min(1).max(1000) }), req.body);
    if (!p) return;
    let kicked = 0;
    for (const id of p.ids) if (kickSession(id)) kicked++;
    addLog('admin_kick', { ip: req.ip, operator: opOf(req), detail: { sessions: p.ids.length, kicked } });
    return ok({ kicked });
  });

  priv.post('/admin/api/sessions/:id/kick', async (req, reply) => {
    if (req.admin!.role === 'viewer') return fail(reply, 403, '无权限');
    const id = pathOf(req).id;
    if (!kickSession(id)) return fail(reply, 404, '会话不存在');
    addLog('admin_kick', { ip: req.ip, operator: opOf(req), detail: { session: id } });
    return ok();
  });
}
