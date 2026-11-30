/** 当前管理员自己：资料、改密码、服务端信息（任何管理员角色） */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { run, one, hashPassword, verifyPassword, addLog, securityWarnings, type AdminRow } from '../../../db.js';
import { getNextSignPublicKeyB64, getSignPublicKeyB64 } from '../../../crypto.js';
import { config } from '../../../config.js';
import { signToken } from '../../../auth.js';
import { geoEnabled } from '../../../services/geo.js';
import { schemaVersion } from '../../../db.js';
import { ok, fail, parseOr400, opOf } from '../shared.js';
import { NO_ALLOW_LIST } from '../../../ratelimit.js';

export async function accountReadRoutes(priv: FastifyInstance): Promise<void> {
  priv.get('/admin/api/me', async (req) =>
    ok({ id: req.admin!.uid, username: req.admin!.username, role: req.admin!.role }),
  );

  // 单独限速（拿到令牌的人不能借这里不限速地试原密码；验密码是同步的 scrypt），成功和失败都留操作日志
  priv.post(
    '/admin/api/password',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute', ...NO_ALLOW_LIST } } },
    async (req, reply) => {
      const p = parseOr400(
        reply,
        z.object({ old_password: z.string().max(128), new_password: z.string().min(6).max(128) }),
        req.body,
      );
      if (!p) return;
      const row = one<AdminRow>('SELECT * FROM admins WHERE id = ?', req.admin!.uid);
      if (!row || !verifyPassword(p.old_password, row.pass_hash)) {
        addLog('admin_password_fail', { ip: req.ip, operator: opOf(req) });
        return fail(reply, 400, '原密码错误');
      }
      run(
        'UPDATE admins SET pass_hash = ?, pass_changed_at = ? WHERE id = ?',
        hashPassword(p.new_password),
        Date.now(),
        row.id,
      );
      addLog('admin_password', { ip: req.ip, operator: opOf(req) });
      // 改密后旧 token 全部失效，返回一枚新 token 让当前会话继续用
      return ok({ token: signToken({ kind: 'admin', uid: row.id, username: row.username, role: row.role }) });
    },
  );

  priv.get('/admin/api/server-info', async (req) =>
    ok({
      sign_pub: getSignPublicKeyB64(),
      sign_pub_next: getNextSignPublicKeyB64(),
      uptime_seconds: Math.floor(process.uptime()),
      node: process.version,
      version: config.version,
      schema_version: schemaVersion(),
      warnings: req.admin!.role === 'super_admin' ? securityWarnings() : [], // 安全检查（系统设置页显示）；内容点名哪个账号还是默认密码，只给 super_admin
      ip_geo: geoEnabled(), // 是否开启 IP 归属地
    }),
  );
}
