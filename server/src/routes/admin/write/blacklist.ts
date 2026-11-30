/** 黑名单 / 白名单的增删（admin 及以上） */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { run, one, getApp, addLog, type BlacklistRow } from '../../../db.js';
import { ok, fail, parseOr400, opOf, nullableTs } from '../shared.js';
import { idParam } from '../../request.js';

export async function blacklistWriteRoutes(priv: FastifyInstance): Promise<void> {
  // 黑名单
  priv.post('/admin/api/blacklist', async (req, reply) => {
    const p = parseOr400(
      reply,
      z.object({
        app_id: z
          .string()
          .min(1)
          .nullable()
          .optional()
          .transform((v) => v ?? null),
        type: z.enum(['ip', 'hwid']),
        value: z
          .string()
          .max(256)
          .transform((s) => s.trim())
          .pipe(z.string().min(1, '值不能为空')),
        note: z.string().max(200).default(''),
        expire_at: nullableTs.refine((v) => v === null || v > Date.now(), '到期时间必须晚于现在'),
        list: z.enum(['black', 'white']).default('black'),
      }),
      req.body,
    );
    if (!p) return;
    if (p.app_id && !getApp(p.app_id)) return fail(reply, 404, '应用不存在');
    const r = run(
      'INSERT INTO blacklist (app_id, type, value, note, expire_at, created_at, list) VALUES (?,?,?,?,?,?,?)',
      p.app_id,
      p.type,
      p.value,
      p.note,
      p.expire_at,
      Date.now(),
      p.list,
    );
    addLog('admin_blacklist_add', {
      appId: p.app_id,
      ip: req.ip,
      operator: opOf(req),
      detail: { type: p.type, value: p.value, list: p.list },
    });
    return ok(one<BlacklistRow>('SELECT * FROM blacklist WHERE id = ?', Number(r.lastInsertRowid)));
  });

  priv.delete('/admin/api/blacklist/:id', async (req, reply) => {
    const id = idParam(req);
    const row = one<BlacklistRow>('SELECT * FROM blacklist WHERE id = ?', id);
    if (!row) return fail(reply, 404, '记录不存在');
    run('DELETE FROM blacklist WHERE id = ?', id);
    addLog('admin_blacklist_remove', {
      appId: row.app_id,
      ip: req.ip,
      operator: opOf(req),
      detail: { type: row.type, value: row.value },
    });
    return ok();
  });
}
