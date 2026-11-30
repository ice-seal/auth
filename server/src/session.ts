/**
 * 会话存储（内存）。
 * 会话由握手创建；login 后与卡密绑定；心跳刷新 last_seen。
 * 正常关机时在线会话会写进数据库、下次启动读回来（session-store.ts）；崩溃 / 强杀后会话全部失效，
 * 客户端收到 1009 后重新握手即可。
 */
import { config } from './config.js';

export interface Session {
  id: string;
  appId: string;
  key: Buffer;
  createdAt: number;
  lastSeen: number;
  lastSeq: number;
  ip: string;
  /** login 成功后填充（试用会话为 null） */
  cardKey: string | null;
  /** 试用会话（按机器码，不挂卡） */
  trial: boolean;
  hwid: string | null;
  version: string | null;
  heartbeatInterval: number;
  /** 被踢 / 被封 / 到期等待通知客户端 */
  kickedCode: number | null;
  /** 第一次观察到 kickedCode 非空的时间（由 isSessionExpired 维护）：给客户端一个宽限期来取走踢出码，之后回收 */
  kickedAt: number | null;
}

const sessions = new Map<string, Session>();
/** cardKey -> Set<sessionId> */
const byCard = new Map<string, Set<string>>();

export function createSession(id: string, appId: string, key: Buffer, ip: string, heartbeatInterval: number): Session {
  const now = Date.now();
  const s: Session = {
    id,
    appId,
    key,
    createdAt: now,
    lastSeen: now,
    lastSeq: 0,
    ip,
    cardKey: null,
    trial: false,
    hwid: null,
    version: null,
    heartbeatInterval,
    kickedCode: null,
    kickedAt: null,
  };
  sessions.set(id, s);
  countIp(ip, 1);
  return s;
}

/**
 * 每个来源 IP（握手时的 IP）现在占着多少个会话。握手时用它限制单个 IP 的会话数：
 * 握手限流是每分钟 30 次，但开了多开的应用里，一个 IP 可以一边握手一边让旧会话保持在线，一天多就能把全局的会话数上限占满，
 * 之后所有人都握不了手。
 */
const byIp = new Map<string, number>();
function countIp(ip: string, delta: number): void {
  const n = (byIp.get(ip) ?? 0) + delta;
  if (n > 0) byIp.set(ip, n);
  else byIp.delete(ip);
}
export function sessionCountOfIp(ip: string): number {
  return byIp.get(ip) ?? 0;
}

export function sessionCount(): number {
  return sessions.size;
}

export function getSession(id: string): Session | undefined {
  return sessions.get(id);
}

/** 已登录（卡密或试用） */
export function isLoggedIn(s: Session): boolean {
  return !!s.cardKey || s.trial;
}

export function bindSessionToTrial(s: Session, hwid: string, version: string): void {
  if (s.cardKey) unindexCard(s);
  s.cardKey = null;
  s.trial = true;
  s.kickedCode = null;
  s.hwid = hwid;
  s.version = version;
}

/** 踢掉某应用下某机器码的试用会话 */
export function kickTrial(appId: string, hwid: string, code: number, exceptSessionId?: string): number {
  let n = 0;
  for (const s of sessions.values()) {
    if (!s.trial || s.appId !== appId || s.hwid !== hwid || s.id === exceptSessionId) continue;
    s.kickedCode = code;
    n++;
  }
  return n;
}

export function hasTrialSession(appId: string, hwid: string): boolean {
  for (const s of sessions.values()) if (s.trial && s.appId === appId && s.hwid === hwid && !s.kickedCode) return true;
  return false;
}

export function bindSessionToCard(s: Session, cardKey: string, hwid: string, version: string): void {
  if (s.cardKey) unindexCard(s);
  s.trial = false;
  s.kickedCode = null;
  s.cardKey = cardKey;
  s.hwid = hwid;
  s.version = version;
  indexCard(s);
}

function indexCard(s: Session): void {
  if (!s.cardKey) return;
  let set = byCard.get(s.cardKey);
  if (!set) {
    set = new Set();
    byCard.set(s.cardKey, set);
  }
  set.add(s.id);
}

/** 关机快照用：此刻在线（已登录、未过期）的会话，含会话密钥 */
export function exportSessions(now = Date.now()): Session[] {
  const out: Session[] = [];
  for (const s of sessions.values()) if (isLoggedIn(s) && !isSessionExpired(s, now)) out.push(s);
  return out;
}

/** 从快照放回一条会话；同 id 已存在时不覆盖 */
export function importSession(s: Session): boolean {
  if (sessions.has(s.id)) return false;
  sessions.set(s.id, s);
  countIp(s.ip, 1);
  indexCard(s);
  return true;
}

function unindexCard(s: Session): void {
  if (!s.cardKey) return;
  const set = byCard.get(s.cardKey);
  if (set) {
    set.delete(s.id);
    if (set.size === 0) byCard.delete(s.cardKey);
  }
}

export function destroySession(id: string): void {
  const s = sessions.get(id);
  if (!s) return;
  unindexCard(s);
  sessions.delete(id);
  countIp(s.ip, -1);
}

/** 返回某张卡的其他在线会话 */
function sessionsOfCard(cardKey: string): Session[] {
  const set = byCard.get(cardKey);
  if (!set) return [];
  const out: Session[] = [];
  for (const id of set) {
    const s = sessions.get(id);
    if (s) out.push(s);
  }
  return out;
}

/** 将某张卡的所有会话标记为被踢（code 1010 / 1002 等），下一次心跳时客户端得知 */
export function kickCard(cardKey: string, code: number, exceptSessionId?: string, onlyHwid?: string): number {
  let n = 0;
  for (const s of sessionsOfCard(cardKey)) {
    if (s.id === exceptSessionId) continue;
    if (onlyHwid !== undefined && s.hwid !== onlyHwid) continue;
    s.kickedCode = code;
    n++;
  }
  return n;
}

/** 踢掉某应用的全部会话 */
export function kickApp(appId: string, code: number): number {
  let n = 0;
  for (const s of sessions.values()) {
    if (s.appId === appId && isLoggedIn(s)) {
      s.kickedCode = code;
      n++;
    }
  }
  return n;
}

export function kickSession(id: string, code = 1010): boolean {
  const s = sessions.get(id);
  if (!s) return false;
  s.kickedCode = code;
  return true;
}

/** 未登录的握手会话总寿命上限：只靠 notices / query 等免登录接口刷新活跃，不能无限续命占满会话上限 */
const ANON_MAX_AGE_MS = 10 * 60_000;

export function isSessionExpired(s: Session, now = Date.now()): boolean {
  const grace = s.heartbeatInterval * 1000 * config.heartbeatGraceFactor;
  // 被踢的会话从被踢起留一个宽限期（客户端下一次心跳会取走踢出码），到点回收，不管它之后还有没有请求
  if (s.kickedCode === null) s.kickedAt = null;
  else if (s.kickedAt === null) s.kickedAt = now;
  if (s.kickedAt !== null && now - s.kickedAt > Math.max(grace, 30_000)) return true;
  if (!isLoggedIn(s)) {
    // 未登录的握手会话给 2 分钟完成登录，且从握手起最多活 10 分钟
    return now - s.lastSeen > 120_000 || now - s.createdAt > ANON_MAX_AGE_MS;
  }
  return now - s.lastSeen > Math.max(grace, 30_000);
}

export function sweepSessions(): number {
  const now = Date.now();
  let n = 0;
  for (const s of sessions.values()) {
    if (isSessionExpired(s, now)) {
      destroySession(s.id);
      n++;
    }
  }
  return n;
}

export function listOnlineSessions(appId?: string, q?: string): Omit<Session, 'key'>[] {
  const out: Omit<Session, 'key'>[] = [];
  const needle = q?.trim().toLowerCase();
  for (const s of sessions.values()) {
    if (!isLoggedIn(s)) continue;
    if (appId && s.appId !== appId) continue;
    if (
      needle &&
      !(
        (s.cardKey ?? '').toLowerCase().includes(needle) ||
        (s.hwid ?? '').toLowerCase().includes(needle) ||
        s.ip.toLowerCase().includes(needle)
      )
    )
      continue;
    const { key: _k, ...rest } = s;
    out.push(rest);
  }
  return out.sort((a, b) => b.lastSeen - a.lastSeen);
}

export function onlineCount(appId?: string): number {
  let n = 0;
  for (const s of sessions.values()) if (isLoggedIn(s) && (!appId || s.appId === appId)) n++;
  return n;
}
