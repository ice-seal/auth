/** 用户留言、公告、代理端公告的列表（任何管理员角色） */
import type { FastifyInstance } from 'fastify';
import { all, count, type AnnouncementRow, type MessageRow, type AgentNoticeRow } from '../../../db.js';
import { pendingCount } from '../../../services/messages.js';
import { ok, paging, messageView } from '../shared.js';
import { queryOf } from '../../request.js';

export async function noticesReadRoutes(priv: FastifyInstance): Promise<void> {
  // 用户留言：列表（任何管理员可看）
  priv.get('/admin/api/messages', async (req) => {
    const q = queryOf(req);
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.app_id) {
      where.push('app_id = ?');
      args.push(q.app_id);
    }
    if (q.status && ['pending', 'replied', 'closed'].includes(q.status)) {
      where.push('status = ?');
      args.push(q.status);
    }
    if (q.q) {
      const like = `%${q.q.replace(/[%_\\]/g, '\\$&')}%`;
      where.push(
        "(card_key LIKE ? ESCAPE '\\' OR contact LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' OR ip LIKE ? ESCAPE '\\')",
      );
      args.push(like, like, like, like);
    }
    const sql = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const { page, page_size } = paging(q);
    const total = count(`SELECT COUNT(*) AS c FROM messages${sql}`, ...args);
    const items = all<MessageRow>(
      `SELECT * FROM messages${sql} ORDER BY id DESC LIMIT ? OFFSET ?`,
      ...args,
      page_size,
      (page - 1) * page_size,
    );
    return ok({ total, page, page_size, items: items.map(messageView), pending: pendingCount(q.app_id || undefined) });
  });

  // 代理端公告列表（任何管理员可看）
  priv.get('/admin/api/agent-notices', async () =>
    ok(
      all<AgentNoticeRow>('SELECT * FROM agent_notices ORDER BY sort, id DESC').map((r) => ({
        ...r,
        enabled: !!r.enabled,
      })),
    ),
  );

  priv.get('/admin/api/announcements', async (req) => {
    const q = queryOf(req);
    const rows = q.app_id
      ? all<AnnouncementRow>('SELECT * FROM announcements WHERE app_id = ? ORDER BY sort, id DESC', q.app_id)
      : all<AnnouncementRow>('SELECT * FROM announcements ORDER BY app_id, sort, id DESC');
    return ok(rows.map((r) => ({ ...r, enabled: !!r.enabled })));
  });
}
