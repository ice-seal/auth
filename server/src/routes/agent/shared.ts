/** 代理后台各组路由共用的小工具：统一的响应格式、参数校验、分页、操作者 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { getAgent, hashPassword, type AgentRow, type Operator } from '../../db.js';
import { ApiError } from '../../errors.js';
import { idParam } from '../request.js';

export const ok = (data: unknown = {}) => ({ code: 0, msg: 'ok', data });
export const fail = (reply: FastifyReply, status: number, msg: string, code: number = status) =>
  reply.status(status).send({ code, msg });

export function parseOr400<S extends z.ZodTypeAny>(
  reply: FastifyReply,
  schema: S,
  input: unknown,
): z.output<S> | undefined {
  const r = schema.safeParse(input);
  if (!r.success) {
    fail(reply, 400, r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    return undefined;
  }
  return r.data;
}
export function paging(q: Record<string, string | undefined>, defSize = 20) {
  const page = Math.max(1, parseInt(q.page ?? '1', 10) || 1);
  const page_size = Math.min(200, Math.max(1, parseInt(q.page_size ?? String(defSize), 10) || defSize));
  return { page, page_size };
}
export function handle(reply: FastifyReply, fn: () => unknown) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ApiError)
      return reply.status(e.httpStatus).send({ code: e.code === 1012 ? 400 : e.code, msg: e.message, data: e.data });
    throw e;
  }
}
export const opOf = (req: FastifyRequest): Operator => ({
  type: 'agent',
  id: req.agent!.id,
  name: req.agent!.username,
});
export const nullableTs = z
  .number()
  .int()
  .nullable()
  .optional()
  .transform((v) => v ?? null);

/** 直属下级，否则 404 */
export function directSub(req: FastifyRequest, reply: FastifyReply): AgentRow | undefined {
  const sub = getAgent(idParam(req));
  if (!sub || sub.parent_id !== req.agent!.id || sub.status === 'deleted') {
    fail(reply, 404, '下级代理不存在');
    return undefined;
  }
  return sub;
}

export const DUMMY_HASH = hashPassword('authsys-dummy-password');
