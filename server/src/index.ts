import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import rateLimit from '@fastify/rate-limit';
import cors from '@fastify/cors';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { ApiError, E } from './errors.js';
import { isWhitelistedIp } from './db.js';
import {
  tightenDataPermissions,
  ensureDefaultAdmin,
  migrate,
  pruneLogs,
  securityWarnings,
  sweepScheduledVars,
} from './db.js';
import { dropProtoKeys, loadOrCreateSignKey, getSignPublicKeyB64, getNextSignPublicKeyB64 } from './crypto.js';
import { sweepSessions } from './session.js';
import { restoreSessions, discardSnapshot, saveSessions } from './session-store.js';
import { clientRoutes } from './routes/client.js';
import { sweepBans } from './services/cards.js';
import { sweepResourceBlobs } from './services/resources.js';
import { pruneFunctionCalls } from './services/functions.js';
import { adminRoutes } from './routes/admin.js';
import { agentRoutes } from './routes/agent.js';
import { opsRoutes } from './routes/ops.js';
import { installRoutes, prepareInstallCode } from './routes/install.js';

async function main(): Promise<void> {
  loadOrCreateSignKey();
  migrate();
  ensureDefaultAdmin();
  const installCode = prepareInstallCode(); // 还没安装（库里没有管理员）时的安装码
  sweepResourceBlobs();
  pruneLogs();
  const restored = restoreSessions(); // 上次正常关机时在线的会话

  const app = Fastify({
    logger: { level: config.logLevel },
    trustProxy: config.trustProxy as boolean | string,
    bodyLimit: 512 * 1024,
  });

  // 允许空的 JSON 请求体（DELETE 等请求前端常带 Content-Type 但无 body）
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body : body.toString('utf8');
    if (!text.trim()) return done(null, undefined);
    // 丢弃 __proto__ / constructor.prototype 键（原型污染；params 会原样进云函数沙箱）
    try {
      done(null, JSON.parse(text, dropProtoKeys));
    } catch (e) {
      const err = e as Error & { statusCode?: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  if (config.corsOrigin) {
    await app.register(cors, {
      origin: config.corsOrigin
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Session'],
    });
  }

  // 统一错误响应：必须在注册路由插件之前设置，否则插件作用域会沿用 Fastify 默认处理器（泄露原始错误信息）
  app.setErrorHandler((err, _req, reply) => {
    // 业务规则不满足时各处抛的 ApiError：按它自己的状态码和提示回。路由里多数地方用 handle() 当场接住了，
    // 这里兜住没接住的（在 handle() 外面调用了会抛 ApiError 的函数），否则它们落到最下面变成 500
    if (err instanceof ApiError) {
      return reply
        .status(err.httpStatus)
        .send({ code: err.code === E.BAD_REQUEST ? 400 : err.code, msg: err.message, data: err.data });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429) return reply.status(429).send({ code: 1016, msg: '请求过于频繁' });
    if ((err as { validation?: unknown }).validation || status === 400)
      return reply.status(400).send({ code: 400, msg: 'bad request' });
    if (status === 404) return reply.status(404).send({ code: 404, msg: 'not found' });
    if (status && status >= 400 && status < 500)
      return reply.status(status).send({ code: status, msg: (err as { message?: string }).message || 'error' });
    app.log.error(err);
    return reply.status(500).send({ code: 500, msg: 'internal error' });
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ code: 404, msg: 'not found' }));

  await app.register(rateLimit, {
    global: true,
    max: config.rateGlobalPerMin,
    timeWindow: '1 minute',
    allowList: (req) => isWhitelistedIp(req.ip), // 白名单 IP 不限流（全局与客户端业务接口共用；登录 / 验证码 / 握手用 NO_ALLOW_LIST 不豁免）
    // 插件会把这里的返回值直接 throw；必须是带 statusCode 的 Error，统一错误处理器才会按 429 → { code: 1016 } 回复（否则落到 500）
    errorResponseBuilder: () => Object.assign(new Error('请求过于频繁'), { statusCode: 429 }),
  });

  // 前端：托管 admin-web 构建产物（admin-web/dist）；接口路由优先于静态文件
  const hasWeb = fs.existsSync(path.join(config.adminWebDist, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: config.adminWebDist,
      prefix: '/admin/',
      decorateReply: false,
      cacheControl: false,
      // index.html 不缓存（否则前端更新后浏览器会引用已不存在的旧 chunk）；带 hash 的静态资源长期缓存
      setHeaders(res, filePath) {
        // 目录请求 /admin/ 时 filePath 可能是目录本身，因此只对 assets 下带 hash 的文件长期缓存，其余一律 no-cache
        // （@fastify/static 10 起这里拿到的是 FastifyReply，用 header() 而不是原生的 setHeader()）
        const normalized = filePath.split('\\').join('/');
        if (/(^|\/)assets\//.test(normalized)) res.header('Cache-Control', 'public, max-age=31536000, immutable');
        else res.header('Cache-Control', 'no-cache');
      },
    });
    app.get('/admin', async (_req, reply) => reply.redirect('/admin/'));
    app.get('/', async (_req, reply) => reply.redirect('/admin/'));
  } else {
    app.log.warn(
      `未找到前端构建产物 ${config.adminWebDist}，请先在 admin-web 目录执行 npm run build（或用 npm run dev 开发）`,
    );
  }

  await app.register(clientRoutes);
  await app.register(adminRoutes);
  await app.register(agentRoutes);
  await app.register(opsRoutes);
  // 安装向导。有托管（systemd / Windows 启动器 / pm2）时改了反代设置就正常退出、等托管拉起；没有托管就请用户手动重启
  await app.register(installRoutes, {
    requestRestart: (why: string) => {
      if (!config.supervisor) return false;
      setTimeout(() => shutdown(why), 500).unref();
      return true;
    },
  });

  // 定时任务里的异常（库被别的进程锁住超过 busy_timeout、磁盘写满）只记日志，不让进程退出 —— 一退出内存里的会话全丢
  const every = (ms: number, name: string, job: () => unknown): void => {
    setInterval(() => {
      try {
        job();
      } catch (e) {
        app.log.error({ err: e, job: name }, '定时任务出错');
      }
    }, ms).unref();
  };
  every(15_000, 'sweepSessions', sweepSessions);
  every(60_000, 'sweepBans', sweepBans);
  every(10_000, 'sweepScheduledVars', sweepScheduledVars); // 定时变量到点 → vars_version+1
  every(6 * 3600_000, 'pruneLogs', () => {
    pruneLogs();
    pruneFunctionCalls();
    tightenDataPermissions();
    sweepResourceBlobs();
  });

  // 正常关机 —— 先停止接新请求、等在途请求结束（seq 才是最终值），再把在线会话写进数据库，下次启动恢复。
  // Windows 上没有 SIGTERM：控制台 Ctrl+C（SIGINT）、Ctrl+Break（SIGBREAK）可用；pm2 用 shutdown_with_message 发 IPC 的 'shutdown'。
  let stopping = false;
  const shutdown = (why: string): void => {
    if (stopping) return;
    stopping = true;
    console.log(`收到 ${why}，正在关闭…`);
    const finish = (): void => {
      try {
        console.log(`已保存 ${saveSessions()} 个在线会话，下次启动时恢复`);
      } catch (e) {
        console.error('保存在线会话失败（下次启动后客户端需要重新登录）', e);
      }
      process.exit(0);
    };
    const timer = setTimeout(finish, 8000); // 有慢下载之类收不了尾的连接时不无限等
    app.close().then(
      () => {
        clearTimeout(timer);
        finish();
      },
      () => {
        clearTimeout(timer);
        finish();
      },
    );
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) process.on(sig, () => shutdown(sig));
  process.on('message', (m) => {
    if (m === 'shutdown') shutdown('shutdown 消息');
  });
  // 由带 IPC 的托管进程拉起（Windows 启动器、pm2）时，托管进程没了就跟着正常退出，不留下一个占着端口、没人管的孤儿进程
  if (process.send) process.on('disconnect', () => shutdown('托管进程断开'));

  await app.listen({ host: config.host, port: config.port });
  discardSnapshot(); // 已经开始对外服务：快照用完了
  for (const w of securityWarnings()) console.warn(`[安全] ${w}`);
  console.log('');
  console.log('========================================');
  console.log(`  AuthSys 网络验证服务端 v${config.version} 已启动`);
  console.log(`  监听:        http://${config.host}:${config.port}`);
  if (restored > 0) console.log(`  恢复会话:    ${restored} 个（上次关机时在线）`);
  if (installCode) {
    console.log('  还没有安装：用浏览器打开下面的地址完成安装（把 <服务器IP> 换成这台服务器的地址）');
    console.log(
      `  安装向导:    http://<服务器IP>${config.port === 80 ? '' : `:${config.port}`}/admin/#/install?code=${installCode}`,
    );
    console.log(`  安装码:      ${installCode}`);
  }
  console.log(`  管理后台:    ${hasWeb ? `http://127.0.0.1:${config.port}/admin/` : '(前端未构建)'}`);
  console.log(`  代理后台:    ${hasWeb ? `http://127.0.0.1:${config.port}/admin/#/agent/login` : '(前端未构建)'}`);
  console.log(`  服务端签名公钥 (请硬编码到客户端):`);
  console.log(`  ${getSignPublicKeyB64()}`);
  const nextPub = getNextSignPublicKeyB64();
  if (nextPub) {
    console.log(`  备用签名公钥 (同样内置到客户端，换钥时不用重新发版):`);
    console.log(`  ${nextPub}`);
  }
  console.log('========================================');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
