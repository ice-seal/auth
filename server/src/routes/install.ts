/**
 * 安装向导接口。全新部署、库里还没有管理员时，部署者在网页上（/admin/#/install）设置超级管理员账号、
 * 反向代理、验证码、备份口令等，取代手改 .env。装好之后这几个接口全部失效。
 *
 * 防抢装：还没安装时谁先打开页面谁就能设管理员。所以安装要凭「安装码」：服务端第一次以未安装状态启动时随机生成，
 * 写进 <数据目录>/install.code（只有运行账号可读），并打印在启动日志里；安装脚本启动服务后读这个文件，
 * 把带安装码的地址打印给部署者。安装码放在地址的 # 后面，不会出现在服务器和反代的访问日志里。
 *
 * - GET  /install/api/status   是否已安装（前端据此决定跳不跳安装页）
 * - POST /install/api/check    { code } → 校验安装码，返回环境信息和建议的设置
 * - POST /install/api/finish   { code, admin, settings, app? } → 建超级管理员、保存设置、可选建第一个应用
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  config,
  applyInstallSettings,
  lockedSettingKeys,
  trustProxyProblem,
  INSTALL_SETTING_KEYS,
  type InstallSettingKey,
} from '../config.js';
import { run, transaction, getApp, hashPassword, isInstalled, addLog } from '../db.js';
import { getSignPublicKeyB64, getNextSignPublicKeyB64 } from '../crypto.js';
import { NO_ALLOW_LIST } from '../ratelimit.js';
import { ok, fail, appSchema, insertApp } from './admin/shared.js';

/** 去掉易混淆字符（0/O/1/I）的 16 位安装码，按 4 位一组显示 */
function newInstallCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(16);
  let s = '';
  for (let i = 0; i < 16; i++) s += alphabet[bytes[i] % alphabet.length]; // 256 是 32 的倍数，没有偏差
  return s.match(/.{4}/g)!.join('-');
}

const normCode = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * 启动时调用：还没安装就确保有一个安装码（已有的沿用，重启不换，安装脚本才读得到同一个），返回它；已安装返回 null，
 * 并清掉残留的安装码文件。
 */
export function prepareInstallCode(): string | null {
  if (isInstalled()) {
    try {
      fs.rmSync(config.installCodePath, { force: true });
    } catch {
      /* 删不掉不影响：装好后安装接口不再认它 */
    }
    return null;
  }
  try {
    const existing = fs.readFileSync(config.installCodePath, 'utf8').trim();
    if (normCode(existing).length === 16) return existing;
  } catch {
    /* 没有就新建 */
  }
  const code = newInstallCode();
  fs.writeFileSync(config.installCodePath, code + '\n', { mode: 0o600 });
  return code;
}

function codeMatches(input: unknown): boolean {
  if (typeof input !== 'string') return false;
  let want: string;
  try {
    want = normCode(fs.readFileSync(config.installCodePath, 'utf8'));
  } catch {
    return false;
  }
  const a = Buffer.from(normCode(input)),
    b = Buffer.from(want);
  return want.length === 16 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** 本机网卡上的 IPv4 地址（不含回环），给「从哪个地址访问」的提示用 */
function localAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}

const isLoopback = (ip: string | undefined): boolean =>
  !!ip && (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1');

/** 设置文件里的一行：值一律加双引号（读取时去掉一对），不允许换行 */
function settingsFileContent(values: Partial<Record<InstallSettingKey, string>>): string {
  const lines = [
    `# 由安装向导写入（${new Date().toISOString()}）。`,
    '# 系统环境变量和 server/.env 里的同名项优先于这里。改了要重启服务端才生效。',
  ];
  for (const k of INSTALL_SETTING_KEYS) if (values[k] !== undefined) lines.push(`${k}="${values[k]}"`);
  return lines.join('\n') + '\n';
}

const noNewline = (s: string): boolean => !/[\r\n\0]/.test(s);

const finishSchema = z.object({
  code: z.string().max(64),
  admin: z.object({
    username: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_.@-]+$/, '用户名只能包含字母数字和 _ . @ -'),
    password: z.string().min(8, '密码至少 8 位').max(128),
  }),
  settings: z.object({
    /** '' = 直接对外，不信任 X-Forwarded-For；否则是反代的 IP / CIDR 列表 */
    trust_proxy: z
      .string()
      .trim()
      .max(500)
      .refine(noNewline)
      .refine((v) => v !== 'true', '不要填 true：会信任客户端伪造的 X-Forwarded-For')
      // 格式不对的值会让服务端重启后起不来（见 config.ts 的 trustProxyProblem），在这里就拦下
      .superRefine((v, ctx) => {
        const problem = trustProxyProblem(v);
        if (problem) ctx.addIssue({ code: 'custom', message: '反向代理地址不对：' + problem });
      })
      .default(''),
    login_captcha: z.enum(['off', 'auto', 'always']).default('always'),
    backup_passphrase: z
      .string()
      .max(200)
      .refine(noNewline, '口令里不能有换行')
      .refine((v) => v === '' || v.length >= 8, '备份口令至少 8 位，或者留空')
      .default(''),
    ip_geo: z.enum(['off', 'ip-api']).default('off'),
    log_retention_days: z.number().int().min(0).max(36500).default(30),
    log_retention_op_days: z.number().int().min(0).max(36500).default(365),
  }),
  /** 顺手建第一个应用；不填就不建 */
  app: z
    .object({
      app_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, '应用 ID 只能包含字母数字下划线横线'),
      name: z.string().trim().min(1).max(100),
    })
    .optional(),
});

export interface InstallRouteOptions {
  /** 有托管（systemd / Windows 启动器 / pm2）时正常退出、等托管拉起；返回 false 表示没有托管、不会自动重启 */
  requestRestart: (why: string) => boolean;
}

export async function installRoutes(app: FastifyInstance, opts: InstallRouteOptions): Promise<void> {
  const limited = { config: { rateLimit: { max: 10, timeWindow: '1 minute', ...NO_ALLOW_LIST } } };
  const gone = { code: 410, msg: '已经安装过了。要重新安装，请清空数据目录后重启服务端' };

  app.get('/install/api/status', async () => ok({ installed: isInstalled(), version: config.version }));

  const envInfo = (req: FastifyRequest) => {
    const remote = req.socket.remoteAddress;
    const forwarded = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : '';
    return {
      version: config.version,
      node: process.version,
      platform: `${os.type()} ${os.release()} ${process.arch}`,
      data_dir: config.dataDir,
      listen: `${config.host}:${config.port}`,
      supervisor: config.supervisor,
      local_addresses: localAddresses(),
      /** 请求是不是经反代转来的：从本机连进来、还带着 X-Forwarded-For */
      via_proxy: isLoopback(remote) && !!forwarded,
      remote_address: remote ?? '',
      /** 建议值：从本机反代过来就信任 127.0.0.1 */
      suggested_trust_proxy: isLoopback(remote) && forwarded ? '127.0.0.1' : '',
      /** 已经由环境变量 / server/.env 指定的项（向导里设了也不生效） */
      locked: lockedSettingKeys,
      current: {
        trust_proxy: config.trustProxy === false ? '' : String(config.trustProxy),
        login_captcha: config.loginCaptcha,
        ip_geo: config.ipGeo,
        log_retention_days: config.logRetentionDays,
        log_retention_op_days: config.logRetentionOpDays,
        backup_passphrase_set: !!process.env.BACKUP_PASSPHRASE,
      },
    };
  };

  app.post('/install/api/check', limited, async (req, reply) => {
    if (isInstalled()) return reply.status(410).send(gone);
    const code = (req.body as { code?: unknown } | undefined)?.code;
    if (!codeMatches(code))
      return fail(
        reply,
        403,
        '安装码不对。安装码在安装脚本最后的输出里，也在服务端启动日志里，或者看数据目录下的 install.code 文件',
      );
    return ok(envInfo(req));
  });

  app.post('/install/api/finish', limited, async (req, reply) => {
    if (isInstalled()) return reply.status(410).send(gone);
    const body = req.body as { code?: unknown } | undefined;
    if (!codeMatches(body?.code)) return fail(reply, 403, '安装码不对');
    const r = finishSchema.safeParse(req.body);
    if (!r.success) return fail(reply, 400, r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const p = r.data;
    const appInput = p.app ? appSchema.parse({ app_id: p.app.app_id, name: p.app.name }) : null;

    const values: Partial<Record<InstallSettingKey, string>> = {
      TRUST_PROXY: p.settings.trust_proxy,
      LOGIN_CAPTCHA: p.settings.login_captcha,
      IP_GEO: p.settings.ip_geo,
      LOG_RETENTION_DAYS: String(p.settings.log_retention_days),
      LOG_RETENTION_OP_DAYS: String(p.settings.log_retention_op_days),
    };
    if (p.settings.backup_passphrase) values.BACKUP_PASSPHRASE = p.settings.backup_passphrase;
    // 已经由环境变量 / server/.env 指定的项：向导里的值本来就不生效，也不写进 settings.env（免得两处写着不一样的值）
    for (const k of lockedSettingKeys) delete values[k];

    // 管理员和第一个应用在同一个事务里：两个人同时提交时只有一个成功（事务里再查一次有没有管理员）
    let raced = false;
    transaction(() => {
      if (isInstalled()) {
        raced = true;
        return;
      }
      run(
        'INSERT INTO admins (username, pass_hash, role, created_at) VALUES (?, ?, ?, ?)',
        p.admin.username,
        hashPassword(p.admin.password),
        'super_admin',
        Date.now(),
      );
      if (appInput && !getApp(appInput.app_id)) insertApp(appInput);
    });
    if (raced) return reply.status(410).send(gone);

    // 设置文件先写临时文件再改名，写到一半断电不会留下半个文件
    const tmp = `${config.settingsEnvPath}.tmp`;
    fs.writeFileSync(tmp, settingsFileContent(values), { mode: 0o600 });
    fs.renameSync(tmp, config.settingsEnvPath);
    try {
      fs.rmSync(config.installCodePath, { force: true });
    } catch {
      /* 已安装后安装码不再被接受，留着也无妨 */
    }

    const operator = { type: 'system' as const, name: '安装向导' };
    addLog('install_finish', {
      ip: req.ip,
      operator,
      detail: {
        admin: p.admin.username,
        app: appInput?.app_id ?? null,
        captcha: p.settings.login_captcha,
        trust_proxy: p.settings.trust_proxy,
        backup_encrypted: !!p.settings.backup_passphrase,
      },
    });
    if (appInput) addLog('admin_app_create', { appId: appInput.app_id, ip: req.ip, operator });

    const { restartNeeded } = applyInstallSettings(values);
    let restarting = false;
    if (restartNeeded) {
      // 先把响应发出去再退出
      restarting = opts.requestRestart('安装完成，重启以应用反向代理设置');
    }
    return ok({
      sign_pub: getSignPublicKeyB64(),
      sign_pub_next: getNextSignPublicKeyB64(),
      app: appInput ? getApp(appInput.app_id) : null,
      restarting,
      restart_required: restartNeeded && !restarting,
      locked: lockedSettingKeys,
    });
  });
}
