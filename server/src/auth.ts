/**
 * 后台鉴权：管理员与代理两套独立 token（HMAC-SHA256 简易 JWT）
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.js';
import { getAgent, one, type AdminRole, type AdminRow, type AgentRow } from './db.js';
import { E } from './errors.js';

let jwtSecret = config.adminJwtSecret;
if (!jwtSecret) {
  if (fs.existsSync(config.jwtSecretPath)) {
    jwtSecret = fs.readFileSync(config.jwtSecretPath, 'utf8').trim();
    // 文件在但内容是空的 / 被截断（比如首次启动写文件时磁盘满）时，不能拿空密钥签发 token ——
    // Node 接受空的 HMAC 密钥，那样任何人都能自己签一个超级管理员 token。直接拒绝启动，让人来处理
    if (jwtSecret.length < 32) {
      throw new Error(
        `${config.jwtSecretPath} 内容不足 32 个字符（文件损坏或被截断）。删掉它重启会自动生成新密钥（所有后台登录失效），或在 .env 里设置 ADMIN_JWT_SECRET`,
      );
    }
  } else {
    jwtSecret = crypto.randomBytes(32).toString('hex');
    // 先写临时文件再改名：不会留下一个写了一半的 jwt.secret
    const tmp = config.jwtSecretPath + '.tmp';
    fs.writeFileSync(tmp, jwtSecret, { mode: 0o600 });
    fs.renameSync(tmp, config.jwtSecretPath);
  }
}

type TokenKind = 'admin' | 'agent';
interface TokenPayload {
  kind: TokenKind;
  uid: number;
  username: string;
  role?: AdminRole;
  iat: number;
  exp: number;
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function signToken(payload: Omit<TokenPayload, 'exp' | 'iat'>, ttlSec = 12 * 3600): string {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const nowMs = Date.now();
  // iat 用毫秒，便于与 pass_changed_at 精确比较；exp 仍为秒
  const body = b64url(JSON.stringify({ ...payload, iat: nowMs, exp: Math.floor(nowMs / 1000) + ttlSec }));
  const sig = crypto.createHmac('sha256', jwtSecret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function verifyToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const expected = crypto.createHmac('sha256', jwtSecret).update(`${parts[0]}.${parts[1]}`).digest();
  const got = Buffer.from(parts[2], 'base64url');
  if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as TokenPayload;
    if (typeof payload.exp !== 'number' || payload.exp < Date.now() / 1000) return null;
    return payload;
  } catch {
    return null;
  }
}

export interface AdminCtx {
  uid: number;
  username: string;
  role: AdminRole;
}

declare module 'fastify' {
  interface FastifyRequest {
    admin?: AdminCtx;
    agent?: AgentRow;
  }
}

function bearer(req: FastifyRequest): string | undefined {
  const auth = req.headers.authorization;
  return auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
}

/** 管理员鉴权；roles 为空表示任意管理员角色 */
export function requireAdmin(...roles: AdminRole[]) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const token = bearer(req);
    const p = token ? verifyToken(token) : null;
    if (!p || p.kind !== 'admin') {
      reply.status(401).send({ code: 401, msg: '未登录或登录已过期' });
      return;
    }
    // 每次都以数据库为准：被删除 / 改角色 / 改密码后旧 token 立即失效
    const row = one<AdminRow>('SELECT * FROM admins WHERE id = ?', p.uid);
    if (!row || passwordChangedAfter(row.pass_changed_at, p.iat)) {
      reply.status(401).send({ code: 401, msg: '登录已失效，请重新登录' });
      return;
    }
    if (roles.length && !roles.includes(row.role)) {
      reply.status(403).send({ code: 403, msg: '无权限' });
      return;
    }
    req.admin = { uid: row.id, username: row.username, role: row.role };
  };
}

/** 代理鉴权：校验 token、状态与到期 */
export async function requireAgent(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = bearer(req);
  const p = token ? verifyToken(token) : null;
  if (!p || p.kind !== 'agent') {
    reply.status(401).send({ code: 401, msg: '未登录或登录已过期' });
    return;
  }
  const agent = getAgent(p.uid);
  if (!agent || passwordChangedAfter(agent.pass_changed_at, p.iat)) {
    reply.status(401).send({ code: 401, msg: '登录已失效，请重新登录' });
    return;
  }
  const now = Date.now();
  if (agent.status !== 'enabled' || (agent.expire_at !== null && agent.expire_at <= now)) {
    reply.status(403).send({ code: E.AGENT_FROZEN, msg: '代理已冻结或已到期' });
    return;
  }
  // 上级被冻结 / 删除 / 到期时，整棵子树一起停用
  if (ancestorBlocked(agent, now)) {
    reply.status(403).send({ code: E.AGENT_FROZEN, msg: '上级代理已冻结或已到期' });
    return;
  }
  req.agent = agent;
}

/** token 签发早于密码修改时间 → 作废（iat 与 pass_changed_at 都是毫秒） */
function passwordChangedAfter(passChangedAt: number | null, iat: number | undefined): boolean {
  if (!passChangedAt) return false;
  if (typeof iat !== 'number') return true;
  return iat < passChangedAt;
}

export function ancestorBlocked(agent: AgentRow, now: number): boolean {
  const ids = agent.path
    .split('/')
    .filter(Boolean)
    .map(Number)
    .filter((id) => id !== agent.id);
  if (!ids.length) return false;
  const ph = ids.map(() => '?').join(',');
  const blocked = one<{ c: number }>(
    `SELECT COUNT(*) AS c FROM agents WHERE id IN (${ph}) AND (status != 'enabled' OR (expire_at IS NOT NULL AND expire_at <= ?))`,
    ...ids,
    now,
  );
  return (blocked?.c ?? 0) > 0;
}
