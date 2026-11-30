/**
 * 管理后台 —— 仅 super_admin：管理员账号、云函数写操作等。
 * 调用方（routes/admin.ts）已经在这个作用域上挂了 requireAdmin('super_admin')。契约见 docs/ADMIN-API.md。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { LIMITS } from '../../limits.js';
import {
  run,
  one,
  all,
  count,
  getApp,
  hashPassword,
  verifyPassword,
  addLog,
  type AdminRow,
  type CloudFunctionRow,
} from '../../db.js';
import {
  createStandbySignKey,
  promoteStandbySignKey,
  getSignPublicKeyB64,
  getNextSignPublicKeyB64,
} from '../../crypto.js';
import {
  executeCode,
  FUNC_NAME_RE,
  MAX_CODE_BYTES,
  MAX_TIMEOUT_MS,
  type CallContext,
} from '../../services/functions.js';
import { ApiError } from '../../errors.js';
import { ok, fail, parseOr400, opOf } from './shared.js';
import { NO_ALLOW_LIST } from '../../ratelimit.js';
import { idParam, pathOf } from '../request.js';

export async function superRoutes(priv: FastifyInstance): Promise<void> {
  // 云函数。代码以服务端进程的权限执行，等同于改服务端代码，只允许 super_admin 增删改与在线测试（任意角色可查看列表）
  const functionSchema = z.object({
    name: z.string().regex(FUNC_NAME_RE, '函数名为字母 / 数字 / 下划线，字母或下划线开头，最长 64'),
    code: z.string().max(MAX_CODE_BYTES, `代码最长 ${MAX_CODE_BYTES / 1024} KB`),
    enabled: z.boolean().default(true),
    timeout_ms: z.number().int().min(LIMITS.cloudFunction.timeoutMsMin).max(MAX_TIMEOUT_MS).default(1000),
    daily_limit: z.number().int().min(0).max(LIMITS.cloudFunction.dailyLimitMax).default(0), // 每张卡每天最多调用次数，0 = 不限
    cost: z.number().int().min(0).max(LIMITS.cloudFunction.costMax).default(0), // 每次调用扣多少点（只对计点卡生效），0 = 不扣
    remark: z.string().max(LIMITS.remarkMax).default(''),
  });
  const funcRow = (id: number) => {
    const r = one<CloudFunctionRow>('SELECT * FROM cloud_functions WHERE id = ?', id);
    return r ? { ...r, enabled: !!r.enabled } : undefined;
  };

  priv.post('/admin/api/apps/:appId/functions', async (req, reply) => {
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    const p = parseOr400(reply, functionSchema, req.body);
    if (!p) return;
    if (one('SELECT 1 AS x FROM cloud_functions WHERE app_id = ? AND name = ?', appId, p.name))
      return fail(reply, 400, '同名函数已存在');
    const now = Date.now();
    const r = run(
      'INSERT INTO cloud_functions (app_id, name, code, enabled, timeout_ms, daily_limit, cost, remark, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      appId,
      p.name,
      p.code,
      p.enabled ? 1 : 0,
      p.timeout_ms,
      p.daily_limit,
      p.cost,
      p.remark,
      now,
      now,
    );
    addLog('admin_function_create', { appId, ip: req.ip, operator: opOf(req), detail: { name: p.name } });
    return ok(funcRow(Number(r.lastInsertRowid)));
  });

  priv.put('/admin/api/apps/:appId/functions/:id', async (req, reply) => {
    const { appId } = pathOf(req);
    const id = idParam(req);
    const row = one<CloudFunctionRow>('SELECT * FROM cloud_functions WHERE id = ? AND app_id = ?', id, appId);
    if (!row) return fail(reply, 404, '函数不存在');
    const p = parseOr400(reply, functionSchema, req.body);
    if (!p) return;
    if (p.name !== row.name && one('SELECT 1 AS x FROM cloud_functions WHERE app_id = ? AND name = ?', appId, p.name))
      return fail(reply, 400, '同名函数已存在');
    run(
      'UPDATE cloud_functions SET name=?, code=?, enabled=?, timeout_ms=?, daily_limit=?, cost=?, remark=?, updated_at=? WHERE id=?',
      p.name,
      p.code,
      p.enabled ? 1 : 0,
      p.timeout_ms,
      p.daily_limit,
      p.cost,
      p.remark,
      Date.now(),
      row.id,
    );
    addLog('admin_function_update', { appId, ip: req.ip, operator: opOf(req), detail: { name: p.name } });
    return ok(funcRow(row.id));
  });

  priv.delete('/admin/api/apps/:appId/functions/:id', async (req, reply) => {
    const { appId } = pathOf(req);
    const id = idParam(req);
    const row = one<CloudFunctionRow>('SELECT * FROM cloud_functions WHERE id = ? AND app_id = ?', id, appId);
    if (!row) return fail(reply, 404, '函数不存在');
    run('DELETE FROM cloud_functions WHERE id = ?', row.id);
    addLog('admin_function_delete', { appId, ip: req.ip, operator: opOf(req), detail: { name: row.name } });
    return ok();
  });

  // 在线测试：用传入的代码（不必先保存）和模拟的 ctx 跑一次，返回结果或错误；不计入调用统计
  priv.post('/admin/api/apps/:appId/functions/test', async (req, reply) => {
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    const p = parseOr400(
      reply,
      z.object({
        code: z.string().max(MAX_CODE_BYTES),
        timeout_ms: z.number().int().min(LIMITS.cloudFunction.timeoutMsMin).max(MAX_TIMEOUT_MS).default(1000),
        params: z.unknown().optional(),
        card_key: z.string().max(128).default('TEST-CARD'),
        hwid: z.string().max(256).default('test-hwid'),
      }),
      req.body,
    );
    if (!p) return;
    const ctx: CallContext = {
      app_id: appId,
      card_key: p.card_key,
      card_type: '测试',
      hwid: p.hwid,
      ip: req.ip,
      is_trial: false,
      expire_at: Date.now() + 86400_000,
      now: Date.now(),
      points: null,
      card_data: {},
    };
    try {
      const out = executeCode(appId, p.code, p.params ?? null, ctx, p.timeout_ms);
      return ok({ ok: true, result: out.result, ms: out.ms });
    } catch (e) {
      if (e instanceof ApiError) return ok({ ok: false, error: e.message });
      throw e;
    }
  });

  priv.get('/admin/api/admins', async () =>
    ok(all<AdminRow>('SELECT id, username, role, created_at, last_login_at FROM admins ORDER BY id')),
  );

  /**
   * 会「造出一个能登录的超级管理员」的操作，除了令牌还要再输一次自己的登录密码——
   * 新建超级管理员、把别人提成超级管理员、给任何管理员重设密码。
   * 签名密钥转正（见下）本来就要求再输密码，理由是「光拿到令牌不够」；但拿到令牌的人可以先新建一个超级管理员、
   * 或者把自己的密码改掉（这里不要旧密码），再用新密码登录去转正，那道检查就白设了。改自己的密码一律走 /admin/api/password（要旧密码）。
   */
  const ownPasswordOk = (req: FastifyRequest, reply: FastifyReply, password: string | undefined): boolean => {
    const me = one<AdminRow>('SELECT * FROM admins WHERE id = ?', req.admin!.uid);
    if (password && me && verifyPassword(password, me.pass_hash)) return true;
    addLog('admin_reauth_fail', { ip: req.ip, operator: opOf(req) });
    fail(reply, 400, password ? '你的登录密码不对' : '这项操作需要再输入一次你自己的登录密码');
    return false;
  };
  /** 要验密码的接口单独限速：验一次密码是一次同步的 scrypt（几十毫秒），也不该能被拿来不限速地试密码 */
  const reauthLimit = { config: { rateLimit: { max: 10, timeWindow: '1 minute', ...NO_ALLOW_LIST } } };

  priv.post('/admin/api/admins', reauthLimit, async (req, reply) => {
    const p = parseOr400(
      reply,
      z.object({
        username: z.string().regex(/^[A-Za-z0-9_]{3,32}$/, '用户名为 3-32 位字母数字下划线'),
        password: z.string().min(6).max(128),
        role: z.enum(['super_admin', 'admin', 'viewer']),
        current_password: z.string().max(128).optional(),
      }),
      req.body,
    );
    if (!p) return;
    if (p.role === 'super_admin' && !ownPasswordOk(req, reply, p.current_password)) return;
    if (one('SELECT id FROM admins WHERE username = ?', p.username)) return fail(reply, 400, '用户名已存在');
    const r = run(
      'INSERT INTO admins (username, pass_hash, role, created_at) VALUES (?,?,?,?)',
      p.username,
      hashPassword(p.password),
      p.role,
      Date.now(),
    );
    addLog('admin_create', { ip: req.ip, operator: opOf(req), detail: { username: p.username, role: p.role } });
    return ok(
      one('SELECT id, username, role, created_at, last_login_at FROM admins WHERE id = ?', Number(r.lastInsertRowid)),
    );
  });

  priv.put('/admin/api/admins/:id', reauthLimit, async (req, reply) => {
    const id = idParam(req);
    const row = one<AdminRow>('SELECT * FROM admins WHERE id = ?', id);
    if (!row) return fail(reply, 404, '管理员不存在');
    const p = parseOr400(
      reply,
      z.object({
        role: z.enum(['super_admin', 'admin', 'viewer']).optional(),
        password: z.string().min(6).max(128).optional(),
        current_password: z.string().max(128).optional(),
      }),
      req.body,
    );
    if (!p) return;
    if (p.role && id === req.admin!.uid) return fail(reply, 400, '不能修改自己的角色');
    if (p.password && id === req.admin!.uid)
      return fail(reply, 400, '改自己的密码请到「系统设置 → 修改密码」（需要原密码）');
    if (
      (p.password || (p.role === 'super_admin' && row.role !== 'super_admin')) &&
      !ownPasswordOk(req, reply, p.current_password)
    )
      return;
    if (
      p.role &&
      p.role !== 'super_admin' &&
      row.role === 'super_admin' &&
      count(`SELECT COUNT(*) AS c FROM admins WHERE role='super_admin'`) <= 1
    )
      return fail(reply, 400, '至少保留一个超级管理员');
    if (p.role) run('UPDATE admins SET role = ? WHERE id = ?', p.role, id);
    if (p.password)
      run(
        'UPDATE admins SET pass_hash = ?, pass_changed_at = ? WHERE id = ?',
        hashPassword(p.password),
        Date.now(),
        id,
      );
    addLog('admin_update', {
      ip: req.ip,
      operator: opOf(req),
      detail: { id, role: p.role, password_changed: !!p.password },
    });
    return ok(one('SELECT id, username, role, created_at, last_login_at FROM admins WHERE id = ?', id));
  });

  priv.delete('/admin/api/admins/:id', async (req, reply) => {
    const id = idParam(req);
    if (id === req.admin!.uid) return fail(reply, 400, '不能删除自己');
    const target = one<AdminRow>('SELECT * FROM admins WHERE id = ?', id);
    if (!target) return fail(reply, 404, '管理员不存在');
    if (target.role === 'super_admin' && count(`SELECT COUNT(*) AS c FROM admins WHERE role='super_admin'`) <= 1)
      return fail(reply, 400, '至少保留一个超级管理员');
    run('DELETE FROM admins WHERE id = ?', id);
    addLog('admin_delete', { ip: req.ip, operator: opOf(req), detail: { id } });
    return ok();
  });

  // ---- 签名密钥轮换：后台点按钮，当场生效（不用登录服务器执行 scripts/sign-key.mjs 再重启） ----

  // 生成备用密钥：只是多放一把钥匙，不影响已发布的客户端。私钥只写进数据目录，不经接口返回
  priv.post('/admin/api/sign-key/standby', async (req, reply) => {
    let next: string | null;
    try {
      next = createStandbySignKey();
    } catch (e) {
      return fail(reply, 500, `生成备用密钥失败：${(e as Error).message}`);
    }
    if (!next)
      return fail(
        reply,
        400,
        getNextSignPublicKeyB64()
          ? '已经有备用密钥了'
          : '数据目录里已经有 server_sign_key.next.pem，但读不出来；请到服务器上检查这个文件',
      );
    addLog('admin_sign_key_standby', { ip: req.ip, operator: opOf(req), detail: { sign_pub_next: next } });
    return ok({ sign_pub: getSignPublicKeyB64(), sign_pub_next: next });
  });

  // 备用密钥转正：只内置了旧公钥的客户端从此握手失败，撤不回来。所以除了 super_admin 的令牌，还要再输一次自己的登录密码——
  // 令牌被人拿到（没锁屏的电脑、被抓到的明文流量）不足以让所有用户掉线
  priv.post('/admin/api/sign-key/promote', reauthLimit, async (req, reply) => {
    const p = parseOr400(reply, z.object({ password: z.string().max(128) }), req.body);
    if (!p) return;
    const me = one<AdminRow>('SELECT * FROM admins WHERE id = ?', req.admin!.uid);
    if (!me || !verifyPassword(p.password, me.pass_hash)) {
      addLog('admin_sign_key_promote_fail', { ip: req.ip, operator: opOf(req) });
      return fail(reply, 400, '密码错误');
    }
    const before = getSignPublicKeyB64();
    let done: { retired: string } | null;
    try {
      done = promoteStandbySignKey();
    } catch (e) {
      return fail(reply, 500, `转正失败，当前密钥没有变：${(e as Error).message}`);
    }
    if (!done) return fail(reply, 400, '还没有备用密钥，先生成一把，并等内置了它的客户端版本铺开');
    addLog('admin_sign_key_promote', {
      ip: req.ip,
      operator: opOf(req),
      detail: { sign_pub: getSignPublicKeyB64(), sign_pub_old: before, retired: done.retired },
    });
    console.warn(`[安全] 签名密钥已由 ${me.username} 在后台转正；原密钥另存为 ${done.retired}`);
    return ok({ sign_pub: getSignPublicKeyB64(), sign_pub_next: null, retired: done.retired });
  });
}
