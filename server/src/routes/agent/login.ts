/** 代理登录与登录验证码（公开接口，不需要令牌） */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { run, one, verifyPassword, addLog, type AgentRow } from '../../db.js';
import { signToken, ancestorBlocked } from '../../auth.js';
import { config } from '../../config.js';
import {
  captchaInfo,
  captchaRequired,
  checkLoginCaptcha,
  clearLoginFail,
  loginThrottled,
  recordLoginFail,
  rememberGoodIp,
} from '../../captcha.js';
import { NO_ALLOW_LIST } from '../../ratelimit.js';
import { E } from '../../errors.js';
import { ok, fail, parseOr400, DUMMY_HASH } from './shared.js';

export async function loginAgentRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/agent/api/login',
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
      if (loginThrottled('agent', req.ip, p.username))
        return reply.status(429).send({ code: 429, msg: '该账号登录失败次数过多，请 15 分钟后再试' });
      // 验证码（auto 模式下连续失败 3 次后要求）
      const capErr = checkLoginCaptcha('agent', req.ip, p.username, p.captcha_id, p.captcha_code);
      if (capErr) return reply.status(400).send({ code: 400, msg: capErr, data: { need_captcha: true } });
      const row = one<AgentRow>('SELECT * FROM agents WHERE username = ?', p.username);
      if (!row || !verifyPassword(p.password, row.pass_hash)) {
        if (!row) verifyPassword(p.password, DUMMY_HASH);
        recordLoginFail('agent', req.ip, p.username);
        addLog('agent_login_fail', { ip: req.ip, operator: { type: 'agent', name: p.username } });
        return reply.status(401).send({
          code: 401,
          msg: '用户名或密码错误',
          data: { need_captcha: captchaRequired('agent', req.ip, p.username) },
        });
      }
      if (row.status !== 'enabled' || (row.expire_at !== null && row.expire_at <= Date.now()))
        return fail(reply, 403, '代理已冻结或已到期', E.AGENT_FROZEN);
      if (ancestorBlocked(row, Date.now())) return fail(reply, 403, '上级代理已冻结或已到期', E.AGENT_FROZEN); // 登录时也按整棵子树停用
      // 真的登录进去了才清失败计数、记常用 IP：放在冻结 / 到期检查之前的话，被冻结的账号也能拿来清计数
      clearLoginFail('agent', req.ip, p.username);
      rememberGoodIp('agent', req.ip, p.username);
      run('UPDATE agents SET last_login_at = ?, last_ip = ? WHERE id = ?', Date.now(), req.ip, row.id);
      addLog('agent_login', {
        ip: req.ip,
        operator: { type: 'agent', id: row.id, name: row.username },
        targetAgentId: row.id,
      });
      return ok({
        token: signToken({ kind: 'agent', uid: row.id, username: row.username }),
        username: row.username,
        nickname: row.nickname,
      });
    },
  );

  /** 登录验证码（公开接口），与管理端共用同一套 */
  app.get(
    '/agent/api/captcha',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute', ...NO_ALLOW_LIST } } },
    async () => ok(captchaInfo()),
  );
}
