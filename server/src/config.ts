import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..');

/**
 * 每行 KEY=VALUE；值两端的一对引号去掉；已经存在的环境变量不覆盖。给了 only 就只读这几个键，
 * 并且已有的值是空串时也覆盖（.env 里写 TRUST_PROXY= 的意思是「用默认」，不该挡住安装向导的设置）
 */
function loadDotEnv(file: string, only?: readonly string[]): void {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    if (only && !only.includes(key)) continue;
    let val = line.slice(eq + 1).trim();
    if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))))
      val = val.slice(1, -1);
    if (process.env[key] === undefined || (only && process.env[key] === '')) process.env[key] = val;
  }
}
loadDotEnv(path.join(serverRoot, '.env'));

// 版本号只有一处来源：server/package.json。启动横幅、server-info 的 version 都读这里
function readVersion(): string {
  try {
    const v = (JSON.parse(fs.readFileSync(path.join(serverRoot, 'package.json'), 'utf8')) as { version?: unknown })
      .version;
    return typeof v === 'string' && v ? v : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const dataDir = path.resolve(serverRoot, process.env.DATA_DIR || './data');
fs.mkdirSync(dataDir, { recursive: true });

/**
 * 安装向导能设置的项。向导把它们写进 <数据目录>/settings.env，优先级最低：
 * 系统环境变量 > server/.env > settings.env。systemd 沙箱里只有数据目录可写，所以不去改 server/.env。
 */
export const INSTALL_SETTING_KEYS = [
  'TRUST_PROXY',
  'LOGIN_CAPTCHA',
  'BACKUP_PASSPHRASE',
  'IP_GEO',
  'LOG_RETENTION_DAYS',
  'LOG_RETENTION_OP_DAYS',
] as const;
export type InstallSettingKey = (typeof INSTALL_SETTING_KEYS)[number];
/** 已经由环境变量或 server/.env 指定了（非空）的项：向导里设了也不会生效，界面上要说明 */
export const lockedSettingKeys: InstallSettingKey[] = INSTALL_SETTING_KEYS.filter((k) => !!process.env[k]);
const settingsEnvPath = path.join(dataDir, 'settings.env');
loadDotEnv(settingsEnvPath, INSTALL_SETTING_KEYS);

/**
 * TRUST_PROXY 的值是否写对了：英文逗号分隔的 IP / CIDR（也接受 loopback、linklocal、uniquelocal 这三个预设名）。
 * 返回 null = 没问题；否则是给人看的原因。
 * 这个值原样交给 Fastify，写错一个字符（中文逗号、空格分隔、localhost、末尾多个逗号）创建实例时就抛异常——
 * 安装向导不先校验的话，填错后服务端按新设置重启就再也起不来，而向导这时已经关了。
 */
export function trustProxyProblem(raw: string): string | null {
  const v = raw.trim();
  if (!v || v === 'false' || v === '0' || v === 'true') return null;
  if (/[，、；;\s]/.test(v.replace(/\s*,\s*/g, ','))) return '多个地址之间用英文逗号分隔（不要用空格、中文逗号或分号）';
  for (const part of v.split(',').map((s) => s.trim())) {
    if (!part) return '有空的一项（多了一个逗号？）';
    if (part === 'loopback' || part === 'linklocal' || part === 'uniquelocal') continue;
    const [addr, prefix, ...rest] = part.split('/');
    const family = net.isIP(addr ?? '');
    if (!family || rest.length)
      return `「${part}」不是 IP 地址或 CIDR 网段（本机的 Nginx 填 127.0.0.1；不能填域名或 localhost）`;
    if (
      prefix !== undefined &&
      !(/^\d{1,3}$/.test(prefix) && Number(prefix) >= 1 && Number(prefix) <= (family === 4 ? 32 : 128))
    )
      return `「${part}」的网段长度不对（IPv4 是 1-32，IPv6 是 1-128）`;
  }
  return null;
}
function parseTrustProxy(raw: string | undefined): boolean | string {
  const v = (raw || '').trim();
  if (!v || v === 'false' || v === '0') return false;
  if (v === 'true') return true;
  const problem = trustProxyProblem(v);
  // 启动时就说清楚哪里不对、去哪改，而不是让 Fastify 抛一句 invalid IP address
  if (problem)
    throw new Error(
      `TRUST_PROXY 的值不对：${problem}。当前值：${v}。请修改 server/.env，或数据目录下的 settings.env（安装向导写的）`,
    );
  return v
    .split(',')
    .map((s) => s.trim())
    .join(',');
}
function parseCaptcha(raw: string | undefined): 'off' | 'auto' | 'always' {
  const v = (raw || 'auto').trim().toLowerCase();
  return v === 'off' || v === 'always' ? v : 'auto';
}
// 留空（LOG_RETENTION_DAYS=）按默认值算，和 .env 里别的项「留空 = 默认」一致；空串不能当成 0（= 永不清理）
function parseRetention(raw: string | undefined, def: number): number {
  return Math.max(0, Math.floor(Number((raw ?? '').trim() || def)) || 0);
}

export const config = {
  version: readVersion(),
  host: process.env.HOST || '0.0.0.0',
  port: Number(process.env.PORT || 8080),
  dataDir,
  dbPath: path.join(dataDir, 'authsys.db'),
  signKeyPath: path.join(dataDir, 'server_sign_key.pem'),
  /** 备用签名密钥（scripts/sign-key.mjs standby 生成；promote 后成为当前密钥） */
  signKeyNextPath: path.join(dataDir, 'server_sign_key.next.pem'),
  jwtSecretPath: path.join(dataDir, 'jwt.secret'),
  /** 安装向导写的设置 */
  settingsEnvPath,
  /** 安装码（还没安装时生成，装好后删除） */
  installCodePath: path.join(dataDir, 'install.code'),
  /**
   * 谁在托管这个进程（安装脚本写进 systemd 单元 / Windows 服务启动器 / pm2 配置）。有托管时进程退出会被自动拉起，
   * 安装向导改了只有重启才生效的设置（TRUST_PROXY）就自己重启；没有托管时请用户手动重启
   */
  supervisor: (process.env.AUTHSYS_SUPERVISOR || '').trim(),
  adminJwtSecret: process.env.ADMIN_JWT_SECRET || '',
  adminUser: process.env.ADMIN_USER || 'admin',
  /** 只有显式设置了 ADMIN_PASS 才在空库上直接建超级管理员（无人值守安装、测试）；否则等安装向导 */
  adminPass: process.env.ADMIN_PASS || '',
  maxClockSkewMs: Number(process.env.MAX_CLOCK_SKEW_MS || 300000),
  logLevel: process.env.LOG_LEVEL || 'info',
  /**
   * 反向代理信任：'' / 'false' = 不信任 X-Forwarded-For（直接暴露时必须如此，否则限流与黑名单可被伪造 IP 绕过）；
   * 'true' = 信任全部；也可填代理 IP / CIDR 列表（逗号分隔）
   */
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  /** 内存会话总量上限（含已登录），超过后握手返回 429，防止被刷握手打满内存 */
  maxSessions: Number(process.env.MAX_SESSIONS || 50000),
  /** 单个来源 IP 的会话数上限（白名单 IP 不限）。默认 1000：网吧、校园网这类上千台机器共用一个出口 IP 的情况够用，又不至于让一个 IP 占满全局上限 */
  maxSessionsPerIp: Number(process.env.MAX_SESSIONS_PER_IP || 1000),
  /** 会话超过 heartbeat_interval 的多少倍未心跳视为离线 */
  heartbeatGraceFactor: 3,
  /** 限流（每 IP 每分钟）：握手 / 加密业务接口 / 后台登录 / 全局 */
  rateHandshakePerMin: Number(process.env.RATE_HANDSHAKE_PER_MIN || 30),
  rateApiPerMin: Number(process.env.RATE_API_PER_MIN || 120),
  rateLoginPerMin: Number(process.env.RATE_LOGIN_PER_MIN || 10),
  rateGlobalPerMin: Number(process.env.RATE_GLOBAL_PER_MIN || 600),
  /** 资源文件单个上限（MB）；内容在 <数据目录>/resources/ 下 */
  resourceMaxMb: Number(process.env.RESOURCE_MAX_MB || 20),
  /** 同一 IP 每天最多新建多少条试用记录（随机机器码刷 trials 表）；白名单 IP 不限 */
  trialPerIpPerDay: Number(process.env.TRIAL_PER_IP_PER_DAY || 50),
  /**
   * 操作日志保留天数。客户端产生的日志（登录、激活、解绑、心跳失败…量大）保留 LOG_RETENTION_DAYS 天；
   * 管理员和代理在后台做的操作（谁封的卡、谁改的价、谁给谁充的值）保留 LOG_RETENTION_OP_DAYS 天。0 = 不清理。
   * 代理余额流水在另一张表里，从不清理。
   */
  logRetentionDays: parseRetention(process.env.LOG_RETENTION_DAYS, 30),
  logRetentionOpDays: parseRetention(process.env.LOG_RETENTION_OP_DAYS, 365),
  /** /metrics 的访问令牌（至少 16 个字符）；不设置就不开放这个地址 */
  metricsToken: (process.env.METRICS_TOKEN || '').trim(),
  /** IP 归属地：off（默认）| ip-api（用 ip-api.com 免费批量接口，会把用户 IP 发给第三方） */
  ipGeo: (process.env.IP_GEO || 'off').trim(),
  /** 代理最大层级 */
  maxAgentLevel: ((): number => {
    const n = Number(process.env.MAX_AGENT_LEVEL || 3);
    if (!Number.isInteger(n) || n < 1 || n > 50) throw new Error('MAX_AGENT_LEVEL 必须是 1-50 的整数');
    return n;
  })(),
  /** 允许跨域的前端地址（开发时 Vite dev server），逗号分隔；为空则不开启 CORS */
  corsOrigin: process.env.CORS_ORIGIN || '',
  /** 前端构建产物目录 */
  adminWebDist: path.resolve(serverRoot, process.env.ADMIN_WEB_DIST || '../admin-web/dist'),
  /** 加密信封内 JSON 最大长度 */
  maxPlaintextBytes: 64 * 1024,
  /** 后台 / 代理登录验证码：off 不启用；auto（默认）同一 IP 对同一账号连续失败 3 次后要求；always 一律要求 */
  loginCaptcha: parseCaptcha(process.env.LOGIN_CAPTCHA),
};

/**
 * 安装向导保存设置后在进程内生效（被环境变量 / .env 锁定的项跳过）。返回是否需要重启：
 * TRUST_PROXY 在创建 Fastify 实例时就定了，改它只能重启；其余几项每次用到时才读 config，改了马上生效。
 */
export function applyInstallSettings(values: Partial<Record<InstallSettingKey, string>>): { restartNeeded: boolean } {
  const before = config.trustProxy;
  for (const k of INSTALL_SETTING_KEYS) {
    const v = values[k];
    if (lockedSettingKeys.includes(k) || v === undefined) continue;
    process.env[k] = v;
  }
  config.trustProxy = parseTrustProxy(process.env.TRUST_PROXY);
  config.loginCaptcha = parseCaptcha(process.env.LOGIN_CAPTCHA);
  config.ipGeo = (process.env.IP_GEO || 'off').trim();
  config.logRetentionDays = parseRetention(process.env.LOG_RETENTION_DAYS, 30);
  config.logRetentionOpDays = parseRetention(process.env.LOG_RETENTION_OP_DAYS, 365);
  return { restartNeeded: before !== config.trustProxy };
}
