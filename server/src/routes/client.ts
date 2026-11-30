import fs from 'node:fs';
/**
 * 客户端接口 /api/v1/*
 * 握手为明文；其余接口全部走加密信封，详见 docs/PROTOCOL.md
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { LIMITS } from '../limits.js';
import { getApp, getVars, addLog, getActiveAnnouncements, isBlacklisted, isWhitelistedIp, transaction } from '../db.js';
import { performHandshake, sealEnvelope, openEnvelope, EnvelopeTooLargeError, getSignPublicKeyB64 } from '../crypto.js';
import {
  createSession,
  sessionCountOfIp,
  getSession,
  destroySession,
  isLoggedIn,
  isSessionExpired,
  type Session,
  sessionCount,
} from '../session.js';
import { NO_ALLOW_LIST, clientApiKey, clientApiMax, junkQuota, sessionQuota } from '../ratelimit.js';
import { ApiError, E, EMSG } from '../errors.js';
import {
  loginCard,
  heartbeat,
  assertSessionAlive,
  unbindCard,
  updateInfo,
  trialLogin,
  queryCard,
  reportTamper,
} from '../services/cards.js';
import { callFunction, FUNC_NAME_RE } from '../services/functions.js';
import { noteClientWarn } from '../services/protect.js';
import { clientResource, resolveDownloadToken, RESOURCE_NAME_RE } from '../services/resources.js';
import { createFeedback, listOwnFeedback, MAX_CONTENT, MAX_CONTACT } from '../services/messages.js';
import {
  consumePoints,
  getCardData,
  clientSetCardData,
  clientDeleteCardData,
  DATA_KEY_RE,
} from '../services/card-extras.js';
import { pathOf } from './request.js';

const handshakeSchema = z.object({
  app_id: z.string().min(1).max(64),
  client_pub: z.string().min(80).max(100),
  client_nonce: z.string().min(20).max(30),
  ts: z.number().int(),
});

const envelopeSchema = z.object({
  iv: z.string().min(10).max(30),
  data: z.string().min(20).max(200_000),
});

const baseReqSchema = z
  .object({
    seq: z.number().int().positive(),
    ts: z.number().int(),
  })
  .passthrough();

/** 客户端自身文件的 SHA-256（可选；应用开了程序指纹校验时才有用） */
const fileHashSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{64}$/)
  .transform((s) => s.toLowerCase())
  .optional();
const loginSchema = z.object({
  card_key: z
    .string()
    .min(1)
    .max(128)
    .transform((s) => s.trim().toUpperCase()),
  hwid: z.string().min(8).max(256),
  version: z.string().max(32).default('0'),
  file_hash: fileHashSchema,
});
const varsSchema = z.object({ keys: z.array(z.string().max(64)).max(100).optional() });
const updateSchema = z.object({ version: z.string().max(32).default('0') });
const trialSchema = z.object({
  hwid: z.string().min(8).max(256),
  version: z.string().max(32).default('0'),
  file_hash: fileHashSchema,
});
const querySchema = z.object({
  card_key: z
    .string()
    .min(1)
    .max(128)
    .transform((s) => s.trim().toUpperCase()),
});
const reportSchema = z.object({ reason: z.string().max(200).default('') });
const callSchema = z.object({ name: z.string().regex(FUNC_NAME_RE), params: z.unknown().optional() });
const resourceSchema = z.object({ name: z.string().regex(RESOURCE_NAME_RE) });
const feedbackSchema = z.object({
  content: z.string().min(1).max(MAX_CONTENT),
  contact: z.string().max(MAX_CONTACT).default(''),
});
// 扣点、卡密数据
const consumeSchema = z.object({
  amount: z.number().int().min(1).max(LIMITS.cards.consumeMax).default(1),
  reason: z.string().max(100).default(''),
});
const dataKeySchema = z.string().regex(DATA_KEY_RE);
const dataGetSchema = z.object({ keys: z.array(dataKeySchema).max(LIMITS.cardData.keysMax).optional() });
const dataSetSchema = z.object({ key: dataKeySchema, value: z.string().max(LIMITS.cardData.valueMax) });
const dataDelSchema = z.object({ key: dataKeySchema });
const unbindSchema = z.object({
  card_key: z
    .string()
    .min(1)
    .max(128)
    .transform((s) => s.trim().toUpperCase()),
  hwid: z.string().min(8).max(256),
});

type Handler = (session: Session, body: Record<string, unknown>, req: FastifyRequest) => unknown;

const handlers: Record<string, Handler> = {
  login(session, body, req) {
    const p = loginSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST, p.error.issues[0]?.message);
    const app = getApp(session.appId);
    if (!app) throw new ApiError(E.APP_DISABLED);
    return transaction(() =>
      loginCard(session, app, { ...p.data, cardKey: p.data.card_key, fileHash: p.data.file_hash, ip: req.ip }),
    ); // 激活 + 绑设备多条写入放一个事务
  },

  heartbeat(session, _body, req) {
    return heartbeat(session, req.ip);
  },

  // 不登录、不绑设备，只凭卡密查状态（买卡前核对、登录不上时查原因）
  query(session, body) {
    const p = querySchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST, p.error.issues[0]?.message);
    const app = getApp(session.appId);
    if (!app) throw new ApiError(E.APP_DISABLED);
    return queryCard(app, p.data.card_key);
  },

  // 客户端自己检测到被篡改时上报 → 封卡 + 拉黑机器码 + 销毁会话
  report(session, body, req) {
    const p = reportSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST);
    const app = getApp(session.appId);
    if (!app) throw new ApiError(E.APP_DISABLED);
    // 被踢掉的会话（设备被换绑 / 解绑、被顶号）在销毁前还有一段宽限期，这期间不能再上报——
    // 否则被换绑走的旧设备可以把这张卡永久封掉，连带把新设备上的用户踢下线
    if (session.kickedCode) throw new ApiError(session.kickedCode);
    transaction(() => reportTamper(session, app, p.data.reason, req.ip));
    return {};
  },

  // 客户端发现了可疑但不确定的情况（例如关键系统函数被挂钩）→ 只记录、进风险列表，不封卡、不断开会话
  warn(session, body, req) {
    const p = reportSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST);
    assertSessionAlive(session);
    noteClientWarn(
      { appId: session.appId, cardKey: session.cardKey ?? null, hwid: session.hwid ?? null, trial: session.trial },
      p.data.reason,
      req.ip,
    );
    return {};
  },

  trial(session, body, req) {
    const p = trialSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST, p.error.issues[0]?.message);
    const app = getApp(session.appId);
    if (!app) throw new ApiError(E.APP_DISABLED);
    return trialLogin(session, app, p.data.hwid, p.data.version, req.ip, p.data.file_hash);
  },

  vars(session, body) {
    // 与心跳同样的校验：被踢 / 封禁 / 到期 / 试用结束后不能再取变量
    assertSessionAlive(session);
    const p = varsSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST);
    const app = getApp(session.appId);
    if (!app) throw new ApiError(E.APP_DISABLED);
    let vars = getVars(session.appId, session.trial); // 试用会话只拿标了「试用可见」的变量（按 key 取也一样）
    if (p.data.keys) {
      const filtered: Record<string, string> = {};
      for (const k of p.data.keys) if (k in vars) filtered[k] = vars[k];
      vars = filtered;
    }
    return { vars, vars_version: app.vars_version };
  },

  update(session, body) {
    const p = updateSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST);
    const app = getApp(session.appId);
    if (!app) throw new ApiError(E.APP_DISABLED);
    return updateInfo(app);
  },

  unbind(session, body, req) {
    const p = unbindSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST, p.error.issues[0]?.message);
    const app = getApp(session.appId);
    if (!app) throw new ApiError(E.APP_DISABLED);
    return transaction(() => unbindCard(app, p.data.card_key, p.data.hwid, req.ip));
  },

  notices(session) {
    return { notices: getActiveAnnouncements(session.appId) };
  },

  // 云函数。需要已登录；与心跳同样的校验（被踢 / 封禁 / 到期后不能再调）
  call(session, body, req) {
    const p = callSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST, p.error.issues[0]?.message);
    const { app, card, now } = assertSessionAlive(session);
    const out = callFunction(
      app,
      p.data.name,
      p.data.params ?? null,
      {
        app_id: app.app_id,
        card_key: session.cardKey ?? '',
        card_type: card?.card_type ?? '试用',
        hwid: session.hwid ?? '',
        ip: req.ip,
        is_trial: session.trial,
        expire_at: card ? card.expire_at : null,
        now,
        points: card ? card.points : null,
        card_data: card ? getCardData(card.id) : {},
      },
      card,
    );
    return { result: out.result, ms: out.ms, points: out.points };
  },

  // 按名取资源文件的元数据（大小 / MD5）和一次性下载地址；下载本身走明文 GET /api/v1/resource/:token
  // 用户留言（需要已登录）。每张卡每天最多 20 条
  feedback(session, body, req) {
    const p = feedbackSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST, p.error.issues[0]?.message);
    assertSessionAlive(session);
    return createFeedback({
      appId: session.appId,
      cardKey: session.cardKey,
      hwid: session.hwid ?? '',
      ip: req.ip,
      contact: p.data.contact,
      content: p.data.content,
    });
  },

  // 本卡（试用按机器码）的留言与管理员回复，最新在前
  feedbacks(session) {
    assertSessionAlive(session);
    return { items: listOwnFeedback(session.appId, session.cardKey, session.hwid ?? '') };
  },

  resource(session, body) {
    const p = resourceSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST, p.error.issues[0]?.message);
    assertSessionAlive(session);
    return clientResource(session.appId, p.data.name);
  },

  // 扣点。只有计点卡真的扣；计时卡照常返回成功（points 为 null）；试用会话没有卡，一律拒绝。
  // 改客户端可以不调用它——值钱的功能请用云函数的「每次调用扣点」，那个扣在服务端
  consume(session, body, req) {
    const p = consumeSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST, p.error.issues[0]?.message);
    const { card } = assertSessionAlive(session);
    if (!card) throw new ApiError(E.POINTS_EXHAUSTED, '试用不能使用需要扣点的功能');
    return consumePoints(card, p.data.amount, p.data.reason, req.ip);
  },

  // 卡密数据——这张卡自己的一组键值。试用会话没有卡：读到的是空，写会被拒绝
  data_get(session, body) {
    const p = dataGetSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST, p.error.issues[0]?.message);
    const { card } = assertSessionAlive(session);
    return { data: card ? getCardData(card.id, p.data.keys) : {} };
  },
  data_set(session, body) {
    const p = dataSetSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST, p.error.issues[0]?.message);
    const { card } = assertSessionAlive(session);
    if (!card) throw new ApiError(E.BAD_REQUEST, '试用没有卡密数据');
    clientSetCardData(card.id, p.data.key, p.data.value);
    return {};
  },
  data_del(session, body) {
    const p = dataDelSchema.safeParse(body);
    if (!p.success) throw new ApiError(E.BAD_REQUEST, p.error.issues[0]?.message);
    const { card } = assertSessionAlive(session);
    if (!card) throw new ApiError(E.BAD_REQUEST, '试用没有卡密数据');
    return { deleted: clientDeleteCardData(card.id, p.data.key) };
  },

  logout(session, _body, req) {
    if (session.cardKey) addLog('logout', { appId: session.appId, cardKey: session.cardKey, ip: req.ip });
    else if (session.trial)
      addLog('logout', { appId: session.appId, ip: req.ip, detail: { hwid: session.hwid, trial: true } });
    destroySession(session.id);
    return {};
  },
};

/** 成功后刷新已登录会话活跃时间的接口：做了登录态校验的（assertSessionAlive），以及刚完成登录的 */
const KEEPALIVE_ENDPOINTS = new Set([
  'login',
  'trial',
  'heartbeat',
  'vars',
  'call',
  'feedback',
  'feedbacks',
  'resource',
  'warn',
  'consume',
  'data_get',
  'data_set',
  'data_del',
]);

/** 同时在传的资源下载数上限。下载是流式的，不占内存，这里限的是同时打开的文件与连接数 */
const MAX_ACTIVE_DOWNLOADS = 16;
const DOWNLOAD_STALL_MS = 60_000;
/** 单个 IP 同时下载的上限，以及判定「故意慢读」的最低速度 */
const MAX_DOWNLOADS_PER_IP = 4;
const DOWNLOAD_MIN_BYTES_PER_SEC = 32 * 1024;
let activeDownloads = 0;
const downloadsByIp = new Map<string, number>();

function plainError(reply: FastifyReply, status: number, code: number, msg?: string) {
  return reply.status(status).send({ code, msg: msg ?? EMSG[code] ?? 'error' });
}

export async function clientRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/time', async () => ({ ts: Date.now() }));
  // 资源文件下载（令牌由加密接口 resource 签发，5 分钟有效）
  app.get(
    '/api/v1/resource/:token',
    {
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } }, // 明文下载口单独限流
    },
    async (req, reply) => {
      const token = pathOf(req).token;
      if (activeDownloads >= MAX_ACTIVE_DOWNLOADS)
        return plainError(reply, 429, E.RATE_LIMIT, '下载的人太多，请稍后再试');
      // 同一个 IP 最多占 MAX_DOWNLOADS_PER_IP 个下载位（白名单 IP 不限），不让一个来源把全部名额占住
      const ip = req.ip;
      const mine = downloadsByIp.get(ip) ?? 0;
      if (mine >= MAX_DOWNLOADS_PER_IP && !isWhitelistedIp(ip))
        return plainError(reply, 429, E.RATE_LIMIT, '同时下载的数量太多，请等前面的下完');
      const r = /^[A-Za-z0-9_-]{20,64}$/.test(token) ? resolveDownloadToken(token) : undefined;
      if (!r) return plainError(reply, 404, E.RESOURCE_NOT_FOUND, '下载地址无效或已过期');
      // 计数到连接关闭为止；60 秒收不动数据的连接直接断开（挡慢读）
      activeDownloads++;
      downloadsByIp.set(ip, mine + 1);
      // 每隔几十秒读几 KB 的连接躲得过上面的空闲超时，所以再给一个总时限：按最低 32 KB/s 算，另加一分钟余量
      const deadline = setTimeout(
        () => req.raw.socket.destroy(),
        DOWNLOAD_STALL_MS + Math.ceil(r.file.size / DOWNLOAD_MIN_BYTES_PER_SEC) * 1000,
      );
      reply.raw.once('close', () => {
        clearTimeout(deadline);
        activeDownloads--;
        const left = (downloadsByIp.get(ip) ?? 1) - 1;
        if (left > 0) downloadsByIp.set(ip, left);
        else downloadsByIp.delete(ip);
      });
      req.raw.socket.setTimeout(DOWNLOAD_STALL_MS, () => req.raw.socket.destroy());
      return reply
        .header('Content-Type', r.meta.content_type || 'application/octet-stream')
        .header('Content-Length', r.file.size)
        .header(
          'Content-Disposition',
          `attachment; filename*=UTF-8''${encodeURIComponent(r.meta.filename || r.meta.name)}`,
        )
        .header('X-Content-MD5', r.meta.md5)
        .header('Cache-Control', 'no-store')
        .send(fs.createReadStream(r.file.path)); // 流式，不把文件读进内存
    },
  );
  app.get('/api/v1/public-key', async () => ({ sign_pub: getSignPublicKeyB64() }));

  app.post(
    '/api/v1/handshake',
    {
      // 握手不吃白名单豁免（否则白名单 IP 后面的任何人都能把会话数上限占满）
      config: { rateLimit: { max: config.rateHandshakePerMin, timeWindow: '1 minute', ...NO_ALLOW_LIST } },
    },
    async (req, reply) => {
      const p = handshakeSchema.safeParse(req.body);
      if (!p.success) return plainError(reply, 400, E.BAD_REQUEST);
      const { app_id, client_pub, client_nonce, ts } = p.data;

      if (Math.abs(Date.now() - ts) > config.maxClockSkewMs) return plainError(reply, 400, E.REPLAY);

      if (sessionCount() >= config.maxSessions) return plainError(reply, 429, E.RATE_LIMIT, '服务繁忙，请稍后再试');
      if (sessionCountOfIp(req.ip) >= config.maxSessionsPerIp && !isWhitelistedIp(req.ip)) {
        return plainError(reply, 429, E.RATE_LIMIT, '这个网络出口的在线数已达上限，请稍后再试');
      }
      const appRow = getApp(app_id);
      if (!appRow) return plainError(reply, 404, E.APP_DISABLED, '应用不存在');
      if (appRow.status === 'disabled') return plainError(reply, 403, E.APP_DISABLED);
      if (isBlacklisted(app_id, 'ip', req.ip)) return plainError(reply, 403, E.BLACKLISTED);
      // 维护中仍允许握手，login 时再告知维护信息（便于客户端展示公告）

      let hs;
      try {
        hs = performHandshake(app_id, client_pub, client_nonce);
      } catch {
        return plainError(reply, 400, E.BAD_REQUEST, 'bad key material');
      }
      createSession(hs.sessionId, app_id, hs.sessionKey, req.ip, appRow.heartbeat_interval);
      return {
        session_id: hs.sessionId,
        server_pub: hs.serverPubB64,
        server_nonce: hs.serverNonceB64,
        ts: hs.ts,
        sig: hs.sigB64,
      };
    },
  );

  app.post(
    '/api/v1/:endpoint',
    {
      // 已登录会话按会话限流，其余按 IP（见 ratelimit.ts）
      config: { rateLimit: { max: clientApiMax, timeWindow: '1 minute', keyGenerator: clientApiKey } },
    },
    async (req, reply) => {
      const endpoint = pathOf(req).endpoint;
      // 按会话限流的请求，限流插件没有扣配额（会话号是明文、谁都能冒用），在下面认证之后自己记：
      // 通过了解密和防重放的记在会话头上；没通过的记在来源 IP 头上。白名单 IP 照旧不限
      const bySession = clientApiKey(req).startsWith('s:') && !isWhitelistedIp(req.ip);
      const tooMany = () => plainError(reply, 429, E.RATE_LIMIT);
      const junk = (): boolean => bySession && !junkQuota(req.ip);
      // 只认 handlers 自己的键（按原型链取的话，/api/v1/constructor 会拿到 Object）
      const handler = Object.hasOwn(handlers, endpoint) ? handlers[endpoint] : undefined;
      if (!handler) return plainError(reply, 404, E.BAD_REQUEST, 'unknown endpoint');

      const sid = req.headers['x-session'];
      if (typeof sid !== 'string' || !/^[0-9a-f]{32}$/.test(sid)) return plainError(reply, 401, E.SESSION_INVALID);
      const session = getSession(sid);
      if (!session || isSessionExpired(session)) {
        if (session) destroySession(sid);
        return plainError(reply, 401, E.SESSION_INVALID);
      }

      const env = envelopeSchema.safeParse(req.body);
      if (!env.success) return junk() ? tooMany() : plainError(reply, 400, E.BAD_REQUEST);

      // 接口名进了信封的 AAD —— 密文只在它本来要去的接口上解得开，响应也只有发起这个接口的调用解得开（见 crypto.ts）
      let plain: unknown;
      let tooLarge = false;
      try {
        plain = openEnvelope(session.id, session.key, endpoint, env.data);
      } catch (e) {
        if (e instanceof EnvelopeTooLargeError) {
          plain = { seq: e.seq, ts: e.ts };
          tooLarge = true;
        } else {
          if (junk()) return tooMany();
          // 解密失败：密钥不匹配、被篡改、或者被人改发到了别的接口，视为会话无效
          return plainError(reply, 401, E.SESSION_INVALID);
        }
      }

      const base = baseReqSchema.safeParse(plain);
      const respond = (seq: number, code: number, msg: string, data: unknown) =>
        reply.send(sealEnvelope(session.id, session.key, endpoint, { seq, ts: Date.now(), code, msg, data }));

      if (!base.success) return junk() ? tooMany() : respond(0, E.BAD_REQUEST, EMSG[E.BAD_REQUEST], null);
      const { seq, ts, ...body } = base.data;

      // 重放的密文是真的（解得开），但谁都能把抓到的包再发一遍：同样不记在会话头上
      if (seq <= session.lastSeq) return junk() ? tooMany() : respond(seq, E.REPLAY, 'seq replay', null);
      if (Math.abs(Date.now() - ts) > config.maxClockSkewMs)
        return junk() ? tooMany() : respond(seq, E.REPLAY, EMSG[E.REPLAY], null);
      session.lastSeq = seq; // 先记下 seq 再看配额：被限流挡下的这条请求之后也不能被人拿去重放
      if (bySession && !sessionQuota(session.id)) return tooMany();
      // 未登录的会话照旧每个请求都算活跃（另有 10 分钟总寿命上限）。
      // 已登录的会话只有「通过了登录态校验的请求」才算活跃：被踢 / 到期的会话不能靠 notices 之类免登录接口一直占着会话槽
      if (!isLoggedIn(session)) session.lastSeen = Date.now();
      // 握手之后才被拉黑的 IP，已登录会话的任何接口都不放行：只在心跳里查的话，不发心跳、靠取变量保活的会话能一直在线
      if (isLoggedIn(session) && isBlacklisted(session.appId, 'ip', req.ip)) {
        destroySession(session.id);
        return respond(seq, E.BLACKLISTED, EMSG[E.BLACKLISTED], null);
      }
      // 明文超过上限。认证和防重放都过了，所以回加密的参数错误（带 seq），客户端不会误以为会话没了
      if (tooLarge) return respond(seq, E.BAD_REQUEST, '请求内容过大', null);

      try {
        const data = handler(session, body as Record<string, unknown>, req);
        if (KEEPALIVE_ENDPOINTS.has(endpoint)) session.lastSeen = Date.now();
        return respond(seq, 0, 'ok', data ?? {});
      } catch (err) {
        if (err instanceof ApiError) {
          // 被踢/封禁/到期后，会话立即销毁；客户端下次需重新握手。
          // 只看会话状态校验类接口（heartbeat / vars）的结果；login / trial / unbind 对别的卡失败不影响当前登录态
          const wasLoggedIn = (!!session.cardKey || session.trial) && (endpoint === 'heartbeat' || endpoint === 'vars');
          if (
            wasLoggedIn &&
            [
              E.KICKED,
              E.CARD_BANNED,
              E.CARD_EXPIRED,
              E.CARD_NOT_FOUND,
              E.HWID_MISMATCH,
              E.TRIAL_ENDED,
              E.BLACKLISTED,
              E.APP_DISABLED,
              E.FROZEN,
              E.VERSION_TOO_LOW,
            ].includes(err.code as never)
          )
            destroySession(session.id);
          return respond(seq, err.code, err.message, err.data ?? null);
        }
        req.log.error(err);
        // 服务端自己出的错（库被锁住超时、磁盘满）回 500 而不是 1012。SDK 把 500–599 当暂时性失败重试；
        // 回「请求参数错误」的话，心跳碰上一次就被判掉线
        return respond(seq, 500, '服务端内部错误，请稍后重试', null);
      }
    },
  );
}
