/** 黑名单 / 白名单列表（任何管理员角色） */
import type { FastifyInstance } from 'fastify';
import { all, count, likeArg, type BlacklistRow } from '../../../db.js';
import { ok, paging } from '../shared.js';
import { queryOf } from '../../request.js';

export async function blacklistReadRoutes(priv: FastifyInstance): Promise<void> {
  priv.get('/admin/api/blacklist', async (req) => {
    const q = queryOf(req);
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.app_id === '*')
      where.push('app_id IS NULL'); // 仅全局
    else if (q.app_id) {
      where.push('app_id = ?');
      args.push(q.app_id);
    }
    if (q.type) {
      where.push('type = ?');
      args.push(q.type);
    }
    if (q.list === 'black' || q.list === 'white') {
      where.push('list = ?');
      args.push(q.list);
    }
    if (q.q) {
      where.push(`(value LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')`);
      args.push(likeArg(q.q), likeArg(q.q));
    }
    const sql = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const { page, page_size } = paging(q);
    const total = count(`SELECT COUNT(*) AS c FROM blacklist${sql}`, ...args);
    const items = all<BlacklistRow>(
      `SELECT * FROM blacklist${sql} ORDER BY id DESC LIMIT ? OFFSET ?`,
      ...args,
      page_size,
      (page - 1) * page_size,
    );
    return ok({ total, page, page_size, items });
  });
}
