/**
 * 运维接口：健康检查与指标。
 *
 * - GET /healthz：给负载均衡 / 监控探活用，不需要登录。只回答「进程活着、数据库能读」，不带版本等信息。
 * - GET /metrics：Prometheus 文本格式。只有设置了 METRICS_TOKEN（至少 16 个字符）才开放，
 *   请求要带 Authorization: Bearer <token>；没设置时这个地址是 404。
 */
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { all, db, schemaVersion } from '../db.js';
import { onlineCount, sessionCount } from '../session.js';

function tokenOk(header: string | undefined): boolean {
  const want = Buffer.from(`Bearer ${config.metricsToken}`);
  const got = Buffer.from(header ?? '');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** 标签值转义（Prometheus 文本格式：反斜杠、双引号、换行） */
function label(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

/** 数据库里的计数查一次缓存 10 秒：抓取间隔通常是 15 秒，没必要每次都扫表 */
let cached: { at: number; text: string } | null = null;
function dbMetrics(now: number): string {
  if (cached && now - cached.at < 10_000) return cached.text;
  const lines: string[] = [];
  lines.push('# HELP authsys_cards 卡密数量（按应用与状态）', '# TYPE authsys_cards gauge');
  for (const r of all<{ app_id: string; status: string; c: number }>(
    'SELECT app_id, status, COUNT(*) AS c FROM cards GROUP BY app_id, status',
  )) {
    lines.push(`authsys_cards{app="${label(r.app_id)}",status="${label(r.status)}"} ${r.c}`);
  }
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  lines.push(
    '# HELP authsys_logs_today 今天（服务器本地时间）记录的日志条数（按动作）',
    '# TYPE authsys_logs_today gauge',
  );
  for (const r of all<{ action: string; c: number }>(
    'SELECT action, COUNT(*) AS c FROM logs WHERE created_at >= ? GROUP BY action',
    dayStart.getTime(),
  )) {
    lines.push(`authsys_logs_today{action="${label(r.action)}"} ${r.c}`);
  }
  lines.push('# HELP authsys_agents 代理数量', '# TYPE authsys_agents gauge');
  lines.push(`authsys_agents ${all<{ c: number }>('SELECT COUNT(*) AS c FROM agents')[0]?.c ?? 0}`);
  cached = { at: now, text: lines.join('\n') };
  return cached.text;
}

export async function opsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/healthz', async (_req, reply) => {
    try {
      db.prepare('SELECT 1').get();
      return reply.header('Cache-Control', 'no-store').send({ status: 'ok' });
    } catch (e) {
      app.log.error(e, '健康检查：数据库不可用');
      return reply.status(503).header('Cache-Control', 'no-store').send({ status: 'error' });
    }
  });

  if (config.metricsToken.length < 16) {
    if (config.metricsToken) app.log.warn('METRICS_TOKEN 少于 16 个字符，/metrics 没有开放');
    return;
  }
  app.get('/metrics', async (req, reply) => {
    if (!tokenOk(req.headers.authorization))
      return reply.status(401).header('WWW-Authenticate', 'Bearer').send({ code: 401, msg: 'unauthorized' });
    const now = Date.now();
    const mem = process.memoryUsage();
    const lines: string[] = [
      '# HELP authsys_info 版本信息（值恒为 1）',
      '# TYPE authsys_info gauge',
      `authsys_info{version="${label(config.version)}",node="${label(process.version)}",schema="${schemaVersion()}"} 1`,
      '# HELP authsys_uptime_seconds 进程已运行秒数',
      '# TYPE authsys_uptime_seconds gauge',
      `authsys_uptime_seconds ${Math.floor(process.uptime())}`,
      '# HELP authsys_sessions 内存里的会话总数（含握手后还没登录的）',
      '# TYPE authsys_sessions gauge',
      `authsys_sessions ${sessionCount()}`,
      '# HELP authsys_sessions_limit 会话总数上限（MAX_SESSIONS）',
      '# TYPE authsys_sessions_limit gauge',
      `authsys_sessions_limit ${config.maxSessions}`,
      '# HELP authsys_online 在线（已登录）会话数，按应用',
      '# TYPE authsys_online gauge',
    ];
    for (const r of all<{ app_id: string }>('SELECT app_id FROM apps ORDER BY app_id'))
      lines.push(`authsys_online{app="${label(r.app_id)}"} ${onlineCount(r.app_id)}`);
    lines.push(
      '# HELP authsys_memory_rss_bytes 进程常驻内存',
      '# TYPE authsys_memory_rss_bytes gauge',
      `authsys_memory_rss_bytes ${mem.rss}`,
      '# HELP authsys_memory_heap_used_bytes V8 堆已用',
      '# TYPE authsys_memory_heap_used_bytes gauge',
      `authsys_memory_heap_used_bytes ${mem.heapUsed}`,
      dbMetrics(now),
    );
    return reply
      .header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
      .header('Cache-Control', 'no-store')
      .send(lines.join('\n') + '\n');
  });
}
