/**
 * 管理后台接口 /admin/api/*  —— 契约见 docs/ADMIN-API.md
 *
 * 这个文件只有登录和「把三层权限的路由挂上去」。路由按权限层级拆在 routes/admin/ 下：
 *   shared.ts  响应包装、校验 schema 等共用部分
 *   read.ts    任意管理员角色（含 viewer）
 *   write.ts   admin / super_admin
 *   super.ts   仅 super_admin
 * 每一层的鉴权钩子在这里挂（onRequest，在解析请求体之前），新增接口时放进对应层级的文件即可。
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { run, one, verifyPassword, addLog, type AdminRow } from '../db.js';
import { config } from '../config.js';
import { requireAdmin, signToken, type AdminCtx } from '../auth.js';
import {
  captchaInfo,
  captchaRequired,
  checkLoginCaptcha,
  clearLoginFail,
  loginThrottled,
  recordLoginFail,
  rememberGoodIp,
} from '../captcha.js';
import { NO_ALLOW_LIST } from '../ratelimit.js';
import { ok, parseOr400, DUMMY_HASH } from './admin/shared.js';
import { readRoutes } from './admin/read.js';
import { writeRoutes } from './admin/write.js';
import { superRoutes } from './admin/super.js';

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  // ---- 登录 ----
  app.post(
    '/admin/api/login',
    { config: { rateLimit: { max: config.rateLoginPerMin, timeWindow: '1 minute', ...NO_ALLOW_LIST } } },
    async (req, reply) => {
      const p = parseOr400(
        reply,
        z.object({
          username: z.string().min(1).max(64),
          password: z.string().min(1).max(128),
          captcha_id: z.string().max(64).optional(),
          captcha_code: z.string().max(16).optional(),
        }),
        req.body,
      );
      if (!p) return;
      // 同一账号失败过多时窗口内直接拒绝（不校验密码）；成功登录过的 IP 不受限
      if (loginThrottled('admin', req.ip, p.username))
        return reply.status(429).send({ code: 429, msg: '该账号登录失败次数过多，请 15 分钟后再试' });
      // 验证码（auto 模式下连续失败 3 次后要求）
      const capErr = checkLoginCaptcha('admin', req.ip, p.username, p.captcha_id, p.captcha_code);
      if (capErr) return reply.status(400).send({ code: 400, msg: capErr, data: { need_captcha: true } });
      const row = one<AdminRow>('SELECT * FROM admins WHERE username = ?', p.username);
      // 用户名不存在时也跑一次密码校验，避免通过响应时间探测账号是否存在
      if (!row || !verifyPassword(p.password, row.pass_hash)) {
        if (!row) verifyPassword(p.password, DUMMY_HASH);
        recordLoginFail('admin', req.ip, p.username);
        addLog('admin_login_fail', { ip: req.ip, operator: { type: 'admin', name: p.username } });
        return reply.status(401).send({
          code: 401,
          msg: '用户名或密码错误',
          data: { need_captcha: captchaRequired('admin', req.ip, p.username) },
        });
      }
      clearLoginFail('admin', req.ip, p.username);
      rememberGoodIp('admin', req.ip, p.username);
      run('UPDATE admins SET last_login_at = ? WHERE id = ?', Date.now(), row.id);
      addLog('admin_login', { ip: req.ip, operator: { type: 'admin', id: row.id, name: row.username } });
      return ok({
        token: signToken({ kind: 'admin', uid: row.id, username: row.username, role: row.role }),
        username: row.username,
        role: row.role,
      });
    },
  );

  /** 登录验证码（公开接口）。required 为 true（always 模式）时前端一开始就显示 */
  app.get(
    '/admin/api/captcha',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute', ...NO_ALLOW_LIST } } },
    async () => ok(captchaInfo()),
  );

  // ---- 任意管理员角色 ----
  app.register(async (priv) => {
    priv.addHook('onRequest', requireAdmin()); // 鉴权放在解析请求体之前（匿名请求不会先被读进 20 MB 的 body）
    await readRoutes(priv);
  });

  // ---- admin / super_admin ----
  app.register(async (priv) => {
    priv.addHook('onRequest', requireAdmin('super_admin', 'admin'));
    await writeRoutes(priv);
  });

  // ---- 仅 super_admin：管理员账号 ----
  app.register(async (priv) => {
    priv.addHook('onRequest', requireAdmin('super_admin'));
    await superRoutes(priv);
  });
}

export type { AdminCtx };
