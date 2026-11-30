/**
 * 登录验证码：服务端生成 SVG 图形验证码，内存保存、5 分钟有效、单次使用。
 * 模式由 LOGIN_CAPTCHA 决定：off 不启用；auto（默认）同一 IP 对同一账号连续失败 3 次后要求；always 一律要求。
 */
import crypto from 'node:crypto';
import { config } from './config.js';

const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 10_000;
const store = new Map<string, { code: string; expires: number }>();

const rnd = (n: number): number => crypto.randomInt(n);
const color = (): string => `rgb(${20 + rnd(120)},${20 + rnd(120)},${20 + rnd(120)})`;

function sweep<T extends { expires: number }>(m: Map<string, T>, now: number): void {
  for (const [k, v] of m) if (v.expires <= now) m.delete(k);
}

/**
 * 字形：4×6 网格上的折线笔画（x 0–4，y 0–6，y 向下）。每个字符是若干条折线，「;」分隔。
 * 验证码不输出 <text> 节点：4 个字符按顺序排列的明文文本，一条正则就读出来了。
 * 每一笔单独成一个 <path>，坐标在服务端做完旋转 / 缩放 / 抖动后写成绝对坐标，再和干扰线一起打乱顺序输出：
 * SVG 里既没有字符，也看不出哪几笔属于哪个字、字的先后顺序。
 */
const GLYPHS: Record<string, string> = {
  A: '0,6 2,0 4,6;1,4 3,4',
  B: '0,0 0,6;0,0 3,0 4,1 4,2 3,3 0,3;3,3 4,4 4,5 3,6 0,6',
  C: '4,1 3,0 1,0 0,1 0,5 1,6 3,6 4,5',
  D: '0,0 0,6;0,0 2,0 4,2 4,4 2,6 0,6',
  E: '4,0 0,0 0,6 4,6;0,3 3,3',
  F: '4,0 0,0 0,6;0,3 3,3',
  G: '4,1 3,0 1,0 0,1 0,5 1,6 3,6 4,5 4,3 2,3',
  H: '0,0 0,6;4,0 4,6;0,3 4,3',
  J: '1,0 4,0;3,0 3,5 2,6 1,6 0,5',
  K: '0,0 0,6;4,0 0,3 4,6',
  L: '0,0 0,6 4,6',
  M: '0,6 0,0 2,3 4,0 4,6',
  N: '0,6 0,0 4,6 4,0',
  P: '0,6 0,0 3,0 4,1 4,2 3,3 0,3',
  Q: '1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0;2,4 4,6',
  R: '0,6 0,0 3,0 4,1 4,2 3,3 0,3;2,3 4,6',
  S: '4,1 3,0 1,0 0,1 0,2 1,3 3,3 4,4 4,5 3,6 1,6 0,5',
  T: '0,0 4,0;2,0 2,6',
  U: '0,0 0,5 1,6 3,6 4,5 4,0',
  V: '0,0 2,6 4,0',
  W: '0,0 1,6 2,3 3,6 4,0',
  X: '0,0 4,6;4,0 0,6',
  Y: '0,0 2,3 4,0;2,3 2,6',
  Z: '0,0 4,0 0,6 4,6',
  '2': '0,1 1,0 3,0 4,1 4,2 0,6 4,6',
  '3': '0,1 1,0 3,0 4,1 4,2 3,3 2,3;3,3 4,4 4,5 3,6 1,6 0,5',
  '4': '3,6 3,0 0,4 4,4',
  '5': '4,0 0,0 0,3 3,3 4,4 4,5 3,6 1,6 0,5',
  '6': '4,1 3,0 1,0 0,1 0,5 1,6 3,6 4,5 4,4 3,3 0,3',
  '7': '0,0 4,0 1,6',
  '8': '1,3 0,2 0,1 1,0 3,0 4,1 4,2 3,3 1,3 0,4 0,5 1,6 3,6 4,5 4,4 3,3',
  '9': '4,3 1,3 0,2 0,1 1,0 3,0 4,1 4,5 3,6 1,6 0,5',
};
const frac = (): number => rnd(1000) / 1000; // [0, 1)

function render(code: string): string {
  const W = 120,
    H = 40;
  const els: string[] = [];
  // 干扰：3 条贯穿曲线 + 6 条和笔画差不多粗细的短线 + 25 个噪点
  for (let i = 0; i < 3; i++) {
    els.push(
      `<path d="M${rnd(20)} ${rnd(H)} C ${rnd(W)} ${rnd(H)}, ${rnd(W)} ${rnd(H)}, ${W - rnd(20)} ${rnd(H)}" stroke="${color()}" stroke-width="1.2" fill="none" opacity="0.6"/>`,
    );
  }
  for (let i = 0; i < 6; i++) {
    const x = rnd(W - 12),
      y = rnd(H - 8);
    els.push(
      `<path d="M${x} ${y} L${x + 3 + rnd(9)} ${y + rnd(9)}" stroke="${color()}" stroke-width="${(1.6 + frac()).toFixed(1)}" stroke-linecap="round" fill="none" opacity="0.55"/>`,
    );
  }
  for (let i = 0; i < 25; i++)
    els.push(`<circle cx="${rnd(W)}" cy="${rnd(H)}" r="1" fill="${color()}" opacity="0.5"/>`);
  // 字符：每个字随机缩放、旋转、平移，每个点再抖一点；每一笔一个 <path>
  for (let i = 0; i < code.length; i++) {
    const glyph = GLYPHS[code[i]!];
    if (!glyph) continue;
    const sx = 3.4 + frac() * 0.9,
      sy = 3.6 + frac() * 0.8; // 字宽约 14–17，字高约 22–26
    const ox = 10 + i * 26 + rnd(6),
      oy = 6 + rnd(6);
    const ang = ((rnd(41) - 20) * Math.PI) / 180;
    const cos = Math.cos(ang),
      sin = Math.sin(ang);
    const cx = 2 * sx,
      cy = 3 * sy; // 绕字的中心转
    const stroke = color(),
      width = (2 + frac() * 0.8).toFixed(1);
    for (const line of glyph.split(';')) {
      const pts = line.split(' ').map((pt) => {
        const [gx, gy] = pt.split(',').map(Number) as [number, number];
        const px = gx * sx - cx + (frac() - 0.5) * 1.2,
          py = gy * sy - cy + (frac() - 0.5) * 1.2;
        return `${(ox + cx + px * cos - py * sin).toFixed(1)} ${(oy + cy + px * sin + py * cos).toFixed(1)}`;
      });
      els.push(
        `<path d="M${pts.join(' L')}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
      );
    }
  }
  // 打乱所有元素的顺序（Fisher–Yates），文档顺序不再透露字的先后
  for (let i = els.length - 1; i > 0; i--) {
    const j = rnd(i + 1);
    [els[i], els[j]] = [els[j]!, els[i]!];
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="#f3f4f6"/>${els.join('')}</svg>`;
}

function createCaptcha(): { id: string; svg: string } {
  const now = Date.now();
  if (store.size >= MAX_ENTRIES) sweep(store, now);
  if (store.size >= MAX_ENTRIES) store.delete(store.keys().next().value as string);
  let code = '';
  for (let i = 0; i < 4; i++) code += CHARS[rnd(CHARS.length)];
  const id = crypto.randomBytes(16).toString('hex');
  store.set(id, { code, expires: now + TTL_MS });
  return { id, svg: render(code) };
}

/** 校验并作废（无论对错都只能用一次） */
function verifyCaptcha(id: string | undefined, code: string | undefined): boolean {
  if (!id || !code) return false;
  const v = store.get(id);
  if (!v) return false;
  store.delete(id);
  return v.expires > Date.now() && v.code === code.trim().toUpperCase();
}

/** GET /{admin,agent}/api/captcha 的响应：required 为 true 时前端一开始就显示验证码 */
export function captchaInfo(): { mode: string; required: boolean; id?: string; svg?: string } {
  if (config.loginCaptcha === 'off') return { mode: 'off', required: false };
  return { mode: config.loginCaptcha, required: config.loginCaptcha === 'always', ...createCaptcha() };
}

// ---------- 登录失败计数（auto 模式按 IP + 账号） ----------

const FAIL_WINDOW_MS = 15 * 60_000;
const FAIL_THRESHOLD = 3;
/** 同一账号在任意 IP 上累计失败到这个数也要验证码（分布式撞库 / 伪造来源 IP 时按 IP 计数失效） */
const USER_FAIL_THRESHOLD = 10;
const fails = new Map<string, { count: number; expires: number }>();
const userFails = new Map<string, { count: number; expires: number }>();
/**
 * 管理员和代理是两张表，用户名各自唯一、互不相干，所以计数要分开记。
 * 两边共用同一套计数的话：代理建一个也叫 admin 的下级，每撞两次管理员密码就用它成功登录一次代理后台，
 * 管理员账号的失败计数被清零、自己的 IP 还被记成「登录成功过」——验证码和 15 分钟锁定都不再触发。
 */
export type LoginRealm = 'admin' | 'agent';
const userKey = (realm: LoginRealm, username: string): string => `${realm}:${username.trim().toLowerCase()}`;
const failKey = (realm: LoginRealm, ip: string, username: string): string => `${ip}|${userKey(realm, username)}`;

function countOf(m: Map<string, { count: number; expires: number }>, k: string): number {
  const f = m.get(k);
  if (!f) return 0;
  if (f.expires <= Date.now()) {
    m.delete(k);
    return 0;
  }
  return f.count;
}

function bump(m: Map<string, { count: number; expires: number }>, k: string, now: number): void {
  if (m.size >= MAX_ENTRIES) sweep(m, now);
  const f = m.get(k);
  if (!f || f.expires <= now) m.set(k, { count: 1, expires: now + FAIL_WINDOW_MS });
  else {
    f.count++;
    f.expires = now + FAIL_WINDOW_MS;
  }
}

export function captchaRequired(realm: LoginRealm, ip: string, username: string): boolean {
  if (config.loginCaptcha === 'off') return false;
  if (config.loginCaptcha === 'always') return true;
  return (
    countOf(fails, failKey(realm, ip, username)) >= FAIL_THRESHOLD ||
    countOf(userFails, userKey(realm, username)) >= USER_FAIL_THRESHOLD
  );
}

export function recordLoginFail(realm: LoginRealm, ip: string, username: string): void {
  const now = Date.now();
  bump(fails, failKey(realm, ip, username), now);
  bump(userFails, userKey(realm, username), now);
}

export function clearLoginFail(realm: LoginRealm, ip: string, username: string): void {
  fails.delete(failKey(realm, ip, username));
  userFails.delete(userKey(realm, username));
}

// ---------- 按账号的失败上限 ----------
// 验证码只能挡脚本小子：同一账号 15 分钟内（任意来源）累计失败到 USER_LOCK_THRESHOLD 次后，
// 窗口内不再校验密码，直接拒绝 —— 撞库速度被压到每账号每 15 分钟 30 次，换 IP 也没用。
// 为了不让攻击者借此把真正的管理员锁在门外：本次进程运行期间成功登录过该账号的 IP 不受这条限制（仍受按 IP 的限流与验证码约束）。
const USER_LOCK_THRESHOLD = 30;
const GOOD_IPS_PER_USER = 10;
const goodIps = new Map<string, string[]>();

/** 该账号是否因失败过多被临时拒绝登录（来自成功登录过的 IP 时不拒绝） */
export function loginThrottled(realm: LoginRealm, ip: string, username: string): boolean {
  if (countOf(userFails, userKey(realm, username)) < USER_LOCK_THRESHOLD) return false;
  return !goodIps.get(userKey(realm, username))?.includes(ip);
}

/** 登录成功：记住这个 IP（每账号最多 10 个，先进先出） */
export function rememberGoodIp(realm: LoginRealm, ip: string, username: string): void {
  const k = userKey(realm, username);
  if (!goodIps.has(k) && goodIps.size >= MAX_ENTRIES) goodIps.delete(goodIps.keys().next().value as string);
  const list = (goodIps.get(k) ?? []).filter((x) => x !== ip);
  list.push(ip);
  goodIps.set(k, list.slice(-GOOD_IPS_PER_USER));
}

/** 登录前校验：返回 null 表示通过（不需要或已正确），否则为应返回给前端的错误信息 */
export function checkLoginCaptcha(
  realm: LoginRealm,
  ip: string,
  username: string,
  id?: string,
  code?: string,
): string | null {
  if (!captchaRequired(realm, ip, username)) return null;
  if (!id || !code) return '请输入验证码';
  if (!verifyCaptcha(id, code)) return '验证码错误或已过期';
  return null;
}
