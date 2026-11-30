/** 概览页的统计（任何管理员角色） */
import type { FastifyInstance } from 'fastify';
import { clientDay } from '../../../day.js';
import { one, all, count, type AppRow } from '../../../db.js';
import { cardStats } from '../../../services/cards.js';
import { onlineCount } from '../../../session.js';
import { ok } from '../shared.js';
import { queryOf } from '../../request.js';

export async function statsReadRoutes(priv: FastifyInstance): Promise<void> {
  // ---- 统计 ----
  priv.get('/admin/api/stats', async (req) => {
    // 「今天」和逐小时的桶按浏览器的时区算（前端带 tz_offset），和页面上别处显示的时间一致
    const day = clientDay(queryOf(req).tz_offset);
    const ds = day.start;
    const trend: { date: string; activations: number; logins: number; made: number }[] = [];
    for (let i = 6; i >= 0; i--) {
      const start = ds - i * 86400_000,
        end = start + 86400_000;
      trend.push({
        date: day.label(start),
        activations: count(`SELECT COUNT(*) AS c FROM cards WHERE activated_at >= ? AND activated_at < ?`, start, end),
        logins: count(
          `SELECT COUNT(*) AS c FROM logs WHERE action='login' AND created_at >= ? AND created_at < ?`,
          start,
          end,
        ),
        made: count(`SELECT COUNT(*) AS c FROM cards WHERE created_at >= ? AND created_at < ?`, start, end),
      });
    }
    // 今日逐小时激活
    const today_hourly = new Array<number>(24).fill(0);
    for (const r of all<{ h: number; c: number }>(
      `SELECT CAST((activated_at - ?) / 3600000 AS INTEGER) AS h, COUNT(*) AS c FROM cards WHERE activated_at >= ? GROUP BY h`,
      ds,
      ds,
    )) {
      if (r.h >= 0 && r.h < 24) today_hourly[r.h] = r.c;
    }
    const per_app = all<Pick<AppRow, 'app_id' | 'name'>>('SELECT app_id, name FROM apps ORDER BY id').map((a) => ({
      ...a,
      online: onlineCount(a.app_id),
      cards: count('SELECT COUNT(*) AS c FROM cards WHERE app_id = ?', a.app_id),
    }));
    return ok({
      apps: count('SELECT COUNT(*) AS c FROM apps'),
      online: onlineCount(),
      agents: count(`SELECT COUNT(*) AS c FROM agents WHERE status != 'deleted'`),
      trials: count('SELECT COUNT(*) AS c FROM trials'),
      cards: cardStats(),
      today_logins: count(`SELECT COUNT(*) AS c FROM logs WHERE action='login' AND created_at >= ?`, ds),
      today_activations: count(`SELECT COUNT(*) AS c FROM cards WHERE activated_at >= ?`, ds),
      today_agent_sales: -(
        one<{ s: number | null }>(
          `SELECT SUM(amount) AS s FROM balance_logs WHERE type = 'make_cards' AND created_at >= ?`,
          ds,
        )?.s ?? 0
      ),
      today_hourly,
      trend,
      per_app,
    });
  });
}
