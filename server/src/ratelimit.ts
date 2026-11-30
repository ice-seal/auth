/**
 * 限流的两个小工具。
 */
import type { FastifyRequest } from 'fastify';
import { config } from './config.js';
import { getSession, isLoggedIn } from './session.js';
import { pathOf } from './routes/request.js';

/**
 * 路由级限流选项：这个接口不吃全局的白名单豁免。
 * 白名单 IP 本意是「自己办公室 / 代理的固定 IP 不被业务接口限流误伤」，但后台登录、验证码、握手不能跟着豁免：
 * 否则白名单 IP 后面的任何人都能不限速地撞后台密码、用握手把会话数上限占满。
 */
export const NO_ALLOW_LIST = { allowList: () => false } as const;

/**
 * 这几个接口带着卡密来、不要求登录态：一律按 IP 计，不随会话走。
 * 否则一个已登录的会话（一张卡、甚至一次试用就够）每分钟能拿自己的配额去试 120 张别人的卡，多开几个会话再成倍。
 */
const BY_IP_ENDPOINTS = new Set(['login', 'trial', 'query', 'unbind']);

/**
 * 加密业务接口（/api/v1/:endpoint）的限流键：已登录的会话按会话计，其余（未握手 / 未登录 / 已被踢）按 IP 计。
 * 全部按 IP 的话：网吧 / 校园网几十台客户端共用一个出口 IP 时光心跳就把 120 次 / 分钟用完，
 * 同 IP 上任何人每分钟发 120 个垃圾请求（不需要握手）也能让别人的心跳收到 1016。
 * 按会话计之后，已登录用户的心跳只和自己会话的配额有关；登录前的请求仍按 IP 共用配额。
 *
 * 这个键是在解密之前、只凭请求头里的会话号算出来的，而会话号在明文 HTTP 里谁都看得见。
 * 所以「按会话」的那部分不能在这里扣配额（否则别人带着你的会话号发垃圾请求就能把你的配额耗光、让你掉线）：
 * 键是 's:' 开头时限流插件放行（见 clientApiMax），由路由在验过密文和 seq 之后自己记数（见 sessionQuota / junkQuota）。
 */
export function clientApiKey(req: FastifyRequest): string {
  const sid = req.headers['x-session'];
  const endpoint = pathOf(req).endpoint ?? '';
  if (!BY_IP_ENDPOINTS.has(endpoint) && typeof sid === 'string' && /^[0-9a-f]{32}$/.test(sid)) {
    const s = getSession(sid);
    if (s && isLoggedIn(s) && s.kickedCode === null) return 's:' + sid;
  }
  return 'ip:' + req.ip;
}

/** 限流插件的上限：按 IP 的键照常限；按会话的键在这里不限，交给路由在认证之后记数 */
export function clientApiMax(_req: FastifyRequest, key: string): number {
  return key.startsWith('s:') ? Number.MAX_SAFE_INTEGER : config.rateApiPerMin;
}

/** 固定一分钟窗口的计数器（路由自己记数用；量很小，不值得再引一个存储） */
class MinuteCounter {
  private readonly m = new Map<string, { n: number; reset: number }>();
  /** 记一次；返回 true = 还在配额内 */
  hit(key: string, max: number, now = Date.now()): boolean {
    if (this.m.size >= 50_000) for (const [k, v] of this.m) if (v.reset <= now) this.m.delete(k);
    const e = this.m.get(key);
    if (!e || e.reset <= now) {
      this.m.set(key, { n: 1, reset: now + 60_000 });
      return max >= 1;
    }
    return ++e.n <= max;
  }
}
const sessionHits = new MinuteCounter();
const junkHits = new MinuteCounter();

/** 已登录会话的配额：只有通过了解密和防重放检查的请求才记在会话头上。返回 true = 放行 */
export function sessionQuota(sessionId: string): boolean {
  return sessionHits.hit(sessionId, config.rateApiPerMin);
}
/**
 * 带着某个已登录会话的会话号、却没通过认证的请求（解不开、重放、格式不对）：记在来源 IP 头上，不动那个会话的配额。
 * 返回 true = 放行（照常回它该得到的错误），false = 这个 IP 的垃圾请求太多了，回 1016。
 */
export function junkQuota(ip: string): boolean {
  return junkHits.hit(ip, config.rateApiPerMin);
}
