/**
 * Windows 上的服务启动器。install.ps1 把它注册成开机启动的计划任务（以低权限的 LOCAL SERVICE 账号运行），它再拉起服务端：
 *
 * - 服务端崩溃或退出就重新拉起（连续很快就退出时逐步拉长等待，最长 30 秒），相当于 systemd 的 Restart=always；
 * - 停止时通过 IPC 发 'shutdown'，服务端处理完在途请求、把在线会话存进数据库再退出（直接结束进程做不到这一点）；
 * - 服务端的输出写到 <数据目录>/logs/server.log，超过 20 MB 换一个文件，留最近 5 个。
 *
 * 控制：deploy/windows/ctl.mjs（install.ps1 在安装目录放了 authsys.cmd 包装它）通过命名管道发 stop / restart / status，
 * 要带上 <数据目录>/control.token 里的口令（数据目录只有 SYSTEM 和管理员能读）。
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeName, dataDirOf } from './common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, '..', '..', 'server');
const dataDir = dataDirOf(serverDir);
const logDir = path.join(dataDir, 'logs');
fs.mkdirSync(logDir, { recursive: true });

// ---------------------------------------------------------------- 日志
const LOG = path.join(logDir, 'server.log');
const LOG_MAX = 20 * 1024 * 1024,
  LOG_KEEP = 5;
let logStream = fs.createWriteStream(LOG, { flags: 'a' });
function rotateIfBig() {
  let size;
  try {
    size = fs.statSync(LOG).size;
  } catch {
    return;
  }
  if (size < LOG_MAX) return;
  logStream.end();
  for (let i = LOG_KEEP - 1; i >= 1; i--) {
    try {
      fs.renameSync(`${LOG}.${i}`, `${LOG}.${i + 1}`);
    } catch {
      /* 没有这一份 */
    }
  }
  try {
    fs.renameSync(LOG, `${LOG}.1`);
  } catch {
    /* 被占用就下次再换 */
  }
  try {
    fs.rmSync(`${LOG}.${LOG_KEEP + 1}`, { force: true });
  } catch {
    /* 无所谓 */
  }
  logStream = fs.createWriteStream(LOG, { flags: 'a' });
}
const note = (msg) => logStream.write(`[service ${new Date().toISOString()}] ${msg}\n`);
setInterval(rotateIfBig, 10 * 60_000).unref();

// ---------------------------------------------------------------- 子进程
let child = null;
let stopping = false;
let restartTimer = null;
let quickExits = 0;
let startedAt = 0;

function start() {
  restartTimer = null;
  rotateIfBig();
  startedAt = Date.now();
  child = spawn(process.execPath, ['dist/index.js'], {
    cwd: serverDir,
    env: { ...process.env, NODE_ENV: 'production', AUTHSYS_SUPERVISOR: 'windows' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });
  note(`启动服务端（pid ${child.pid}）`);
  child.stdout.on('data', (d) => logStream.write(d));
  child.stderr.on('data', (d) => logStream.write(d));
  child.on('exit', (code, signal) => {
    note(`服务端退出（code ${code}${signal ? `，signal ${signal}` : ''}）`);
    child = null;
    if (stopping) {
      finish();
      return;
    }
    // 正常运行过一阵才退出的（比如安装向导要求重启）马上拉起；刚起来就退的逐步拉长等待，别刷满日志
    quickExits = Date.now() - startedAt < 30_000 ? quickExits + 1 : 0;
    const delay = quickExits === 0 ? 1000 : Math.min(30_000, 2000 * 2 ** (quickExits - 1));
    restartTimer = setTimeout(start, delay);
  });
}

/** 让服务端正常退出（IPC 'shutdown'），12 秒还没退就强制结束 */
function stopChild() {
  if (!child) return;
  const c = child;
  try {
    c.send('shutdown');
  } catch {
    c.kill();
  }
  setTimeout(() => {
    if (c.exitCode === null) {
      note('服务端 12 秒内没有退出，强制结束');
      c.kill();
    }
  }, 12_000).unref();
}

function finish() {
  note('启动器退出');
  try {
    fs.rmSync(tokenPath, { force: true });
  } catch {
    /* 无所谓 */
  }
  logStream.end(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

function stopAll() {
  if (stopping) return;
  stopping = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (child) stopChild();
  else finish();
}

// ---------------------------------------------------------------- 控制管道
const tokenPath = path.join(dataDir, 'control.token');
const token = crypto.randomBytes(24).toString('hex');
fs.writeFileSync(tokenPath, token, { mode: 0o600 });

const control = net.createServer((sock) => {
  let buf = '';
  sock.setEncoding('utf8');
  sock.setTimeout(5000, () => sock.destroy());
  sock.on('data', (d) => {
    buf += d;
    if (buf.length > 1024) return sock.destroy();
    const nl = buf.indexOf('\n');
    if (nl < 0) return;
    const [tok, cmd] = buf.slice(0, nl).trim().split(/\s+/);
    const a = Buffer.from(tok || ''),
      b = Buffer.from(token);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      sock.end('ERR 口令不对\n');
      return;
    }
    if (cmd === 'status')
      sock.end(
        `OK ${child ? `运行中（pid ${child.pid}，已运行 ${Math.round((Date.now() - startedAt) / 1000)} 秒）` : '服务端没有在运行，正在等待重新拉起'}\n`,
      );
    else if (cmd === 'restart') {
      note('收到 restart');
      sock.end('OK 正在重启\n');
      if (child) stopChild();
      else if (!restartTimer) start();
    } else if (cmd === 'stop') {
      note('收到 stop');
      sock.end('OK 正在停止\n');
      stopAll();
    } else sock.end('ERR 不认识的命令\n');
  });
  sock.on('error', () => {});
});
control.on('error', (e) => {
  // 已经有一个启动器在运行（管道名被占用）：不要再起第二个服务端
  note(`控制管道打不开：${e.message}。可能已经有一个启动器在运行，退出`);
  process.exit(1);
});
control.listen(pipeName(serverDir), () => start());

for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(sig, stopAll);
