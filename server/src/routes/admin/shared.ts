/**
 * 管理后台接口共用的东西：响应包装、参数校验、分页、操作者、各资源的校验 schema。
 * 各层级的路由在同目录的 read.ts / write.ts / super.ts。
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { LIMITS } from '../../limits.js';
import { INTEGRITY_MODES } from '../../services/protect.js';
import { hashPassword, run, transaction, seedCardTypes, type Operator, type MessageRow } from '../../db.js';
import { ALL_CAPS } from '../../db.js';
import { ApiError } from '../../errors.js';

// ---------- 工具 ----------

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

export const opOf = (req: FastifyRequest): Operator => ({
  type: 'admin',
  id: req.admin!.uid,
  name: req.admin!.username,
});
/** 留言行给前端：from_admin 转布尔 */
export const messageView = (m: MessageRow) => ({ ...m, from_admin: !!m.from_admin });

/** 将 ApiError 转为 HTTP 响应 */
export function handle(reply: FastifyReply, fn: () => unknown) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ApiError)
      return reply.status(e.httpStatus).send({ code: e.code === 1012 ? 400 : e.code, msg: e.message, data: e.data });
    throw e;
  }
}

/** 操作日志里记下「授权了哪些卡种、各是什么价」（只记条数的话，事后查不出哪个价被改成了多少）。最多记 200 条 */
export function permsLogDetail(perms: { card_type_id: number; price: number | null }[]): string {
  const shown = perms
    .slice(0, 200)
    .map((x) => `${x.card_type_id}:${x.price ?? '默认'}`)
    .join(',');
  return perms.length > 200 ? shown + ',…' : shown;
}

/** 导出卡号时的筛选条件摘要（写进操作日志）：只留用到了的条件，粘贴的卡号只记个数 */
export function exportFilterSummary(q: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of [
    'app_id',
    'status',
    'batch_id',
    'card_type_id',
    'creator',
    'q',
    'time_field',
    'from',
    'to',
    'exclude_banned',
    'include_subs',
  ]) {
    const v = q[k];
    if (v !== undefined && v !== '') out[k] = v.slice(0, 100);
  }
  if (q.keys) out.keys = `${q.keys.split(',').length} 个`;
  return out;
}

export const nullableTs = z
  .number()
  .int()
  .min(0)
  .max(4102444800000)
  .nullable()
  .optional()
  .transform((v) => v ?? null); // 毫秒时间戳，上限 2100 年

// ---------- 校验 ----------

export const appSchema = z.object({
  app_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'app_id 只能包含字母数字下划线横线'),
  name: z.string().min(1).max(LIMITS.app.nameMax),
  status: z.enum(['enabled', 'disabled', 'maintenance']).default('enabled'),
  maintenance_msg: z.string().max(500).default(''),
  latest_version: z.string().max(32).default('1.0.0'),
  min_version: z.string().max(32).default(''),
  force_update: z.boolean().default(false),
  update_url: z.string().max(1000).default(''),
  update_notes: z.string().max(5000).default(''),
  update_md5: z.string().max(64).default(''),
  heartbeat_interval: z
    .number()
    .int()
    .min(LIMITS.app.heartbeatIntervalMin)
    .max(LIMITS.app.heartbeatIntervalMax)
    .default(30),
  allow_multi_login: z.boolean().default(false),
  max_unbinds: z.number().int().min(-1).max(LIMITS.app.maxUnbindsMax).default(3),
  unbind_deduct_hours: z.number().min(0).max(LIMITS.app.unbindDeductHoursMax).default(0),
  trial_enabled: z.boolean().default(false),
  trial_seconds: z.number().int().min(LIMITS.app.trialSecondsMin).max(LIMITS.app.trialSecondsMax).default(86400),
  integrity_mode: z.enum(INTEGRITY_MODES).optional(), // 程序指纹校验；不带则保持原值（新建为 off）
});

/** 新建一个应用并带上默认卡种（后台「新建应用」与安装向导共用） */
export function insertApp(p: z.output<typeof appSchema>): void {
  transaction(() => {
    run(
      `INSERT INTO apps (app_id, name, status, maintenance_msg, latest_version, min_version, force_update, update_url, update_notes, update_md5,
      heartbeat_interval, allow_multi_login, max_unbinds, unbind_deduct_hours, trial_enabled, trial_seconds, integrity_mode, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      p.app_id,
      p.name,
      p.status,
      p.maintenance_msg,
      p.latest_version,
      p.min_version,
      p.force_update ? 1 : 0,
      p.update_url,
      p.update_notes,
      p.update_md5,
      p.heartbeat_interval,
      p.allow_multi_login ? 1 : 0,
      p.max_unbinds,
      p.unbind_deduct_hours,
      p.trial_enabled ? 1 : 0,
      p.trial_seconds,
      p.integrity_mode ?? 'off',
      Date.now(),
    );
    seedCardTypes(p.app_id);
  });
}

export const cardTypeSchema = z.object({
  app_id: z.string().min(1),
  name: z.string().min(1).max(LIMITS.cardType.nameMax),
  duration_seconds: z.number().int().positive().max(LIMITS.cardType.durationSecondsMax).nullable(),
  price: z.number().int().min(0).max(LIMITS.cardType.priceMax).default(0),
  agent_allowed: z.boolean().default(true),
  enabled: z.boolean().default(true),
  sort: z.number().int().min(-LIMITS.sortAbsMax).max(LIMITS.sortAbsMax).default(0),
  max_devices: z.number().int().min(1).max(LIMITS.cardType.maxDevicesMax).default(1),
  prefix: z
    .string()
    .regex(
      new RegExp(`^[A-Za-z0-9]{0,${LIMITS.cardType.prefixMax}}$`),
      `前缀最多 ${LIMITS.cardType.prefixMax} 位字母或数字`,
    )
    .default('')
    .transform((v) => v.toUpperCase()),
  // 周期免费解绑（两个都 > 0 才启用）
  free_unbinds: z.number().int().min(0).max(LIMITS.cardType.freeUnbindsMax).default(0),
  free_unbind_period_days: z.number().int().min(0).max(LIMITS.cardType.freeUnbindPeriodDaysMax).default(0),
  // 每张卡带的点数；0 = 不计点（纯计时卡）。只影响之后生成的卡
  points: z.number().int().min(0).max(LIMITS.cardType.pointsMax).default(0),
});

export const varSchema = z.object({
  key: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
  value: z.string().max(20000),
  remark: z.string().max(LIMITS.remarkMax).default(''),
  start_at: nullableTs,
  trial_visible: z.boolean().optional(), // 是否也发给试用会话；不带 = 新变量不可见、已有变量保持原设置
});

export const agentNoticeSchema = z.object({
  title: z.string().min(1).max(LIMITS.notice.titleMax),
  content: z.string().max(LIMITS.notice.contentMax).default(''),
  type: z.enum(['info', 'warning', 'popup']).default('info'),
  enabled: z.boolean().default(true),
  sort: z.number().int().min(-LIMITS.sortAbsMax).max(LIMITS.sortAbsMax).default(0),
  start_at: nullableTs,
  end_at: nullableTs,
});

export const announcementSchema = z.object({
  app_id: z.string().min(1),
  title: z.string().min(1).max(LIMITS.notice.titleMax),
  content: z.string().max(LIMITS.notice.contentMax).default(''),
  type: z.enum(['info', 'warning', 'popup']).default('info'),
  enabled: z.boolean().default(true),
  sort: z.number().int().min(-LIMITS.sortAbsMax).max(LIMITS.sortAbsMax).default(0),
  start_at: nullableTs,
  end_at: nullableTs,
});

export const permsSchema = z
  .array(
    z.object({
      card_type_id: z.number().int().positive(),
      price: z.number().int().min(0).max(LIMITS.cardType.priceMax).nullable(), // 单价（分）上限 100 万元
    }),
  )
  .max(1000);
export const agentCreateSchema = z.object({
  username: z.string().regex(/^[A-Za-z0-9_]{3,32}$/, '用户名为 3-32 位字母数字下划线'),
  password: z.string().min(6).max(128),
  nickname: z.string().max(LIMITS.agent.nicknameMax).default(''),
  parent_id: z.number().int().positive().nullable().optional(),
  max_sub_agents: z.number().int().min(0).max(LIMITS.agent.maxSubAgentsMax).default(0),
  expire_at: nullableTs,
  note: z.string().max(LIMITS.agent.noteMax).default(''),
  caps: z.array(z.enum(ALL_CAPS)).optional(),
  initial_balance: z.number().int().min(0).max(1_000_000_00).optional(),
  perms: permsSchema.optional(),
});
export const agentUpdateSchema = z.object({
  nickname: z.string().max(LIMITS.agent.nicknameMax).optional(),
  max_sub_agents: z.number().int().min(0).max(LIMITS.agent.maxSubAgentsMax).optional(),
  expire_at: z.number().int().nullable().optional(),
  note: z.string().max(LIMITS.agent.noteMax).optional(),
  status: z.enum(['enabled', 'frozen']).optional(),
  caps: z.array(z.enum(ALL_CAPS)).optional(),
});

export const DUMMY_HASH = hashPassword('authsys-dummy-password');
/** 日志导出一次最多多少行 */
export const LOG_EXPORT_MAX = 100_000;
