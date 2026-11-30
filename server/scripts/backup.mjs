#!/usr/bin/env node
/**
 * AuthSys 数据备份：在线一致性备份 SQLite（VACUUM INTO，服务运行中可用），并保留最近 N 份。
 *
 *   node scripts/backup.mjs [--keep 14] [--dir ./data/backups]
 *   node scripts/backup.mjs --decrypt <备份目录里的 .enc 文件> [--out <输出文件>]
 *
 * 一并带走的：
 * - 签名私钥 server_sign_key.pem（丢了客户端就全部失效）、备用签名私钥、jwt.secret、.env：内容有变化才复制；
 * - 资源文件（内容在 <数据目录>/resources/ 下，不在数据库里）：复制到 <备份目录>/resources/，
 *   只复制备份目录里还没有的；所有保留着的数据库备份都不再引用的文件会被清掉。
 *
 * 加密：设了环境变量 BACKUP_PASSPHRASE（可以写在 server/.env）时，数据库备份、密钥和 .env 都以
 * AES-256-GCM 加密后落盘（文件名多一个 .enc），口令经 scrypt 派生密钥。数据库里有全部卡密明文，
 * 备份通常还要拷到别的机器，加密后备份文件单独泄露不等于卡密泄露。口令请另外记在别处：忘了口令，备份就解不开。
 * 资源文件本来就是发给客户端的内容，不加密。
 *
 * 环境变量 DATA_DIR 与服务端一致（默认 ./data，相对 server 目录）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 读取 .env，再读安装向导写的 <数据目录>/settings.env（与服务端相同规则：已存在的环境变量优先，settings.env 只认那几项）
function loadEnvFile(file, only) {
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
const envFile = path.join(serverRoot, '.env');
loadEnvFile(envFile);
const settingsFile = path.join(path.resolve(serverRoot, process.env.DATA_DIR || './data'), 'settings.env');
loadEnvFile(settingsFile, [
  'TRUST_PROXY',
  'LOGIN_CAPTCHA',
  'BACKUP_PASSPHRASE',
  'IP_GEO',
  'LOG_RETENTION_DAYS',
  'LOG_RETENTION_OP_DAYS',
]);

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const passphrase = process.env.BACKUP_PASSPHRASE || '';

// ---------- 加密文件格式：魔数 "ASBK1" | salt 16 | iv 12 | 密文 | tag 16 ----------
const MAGIC = Buffer.from('ASBK1');
const CHUNK = 1 << 20;
const deriveKey = (pass, salt) =>
  crypto.scryptSync(pass, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });

function encryptFile(src, dst, pass) {
  const salt = crypto.randomBytes(16),
    iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(pass, salt), iv);
  const tmp = `${dst}.tmp`;
  const inFd = fs.openSync(src, 'r'),
    outFd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeSync(outFd, Buffer.concat([MAGIC, salt, iv]));
    const buf = Buffer.allocUnsafe(CHUNK);
    for (let n; (n = fs.readSync(inFd, buf, 0, CHUNK, null)) > 0;)
      fs.writeSync(outFd, cipher.update(buf.subarray(0, n)));
    fs.writeSync(outFd, cipher.final());
    fs.writeSync(outFd, cipher.getAuthTag());
  } finally {
    fs.closeSync(inFd);
    fs.closeSync(outFd);
  }
  fs.renameSync(tmp, dst);
}

function decryptFile(src, dst, pass) {
  const total = fs.statSync(src).size;
  const headLen = MAGIC.length + 16 + 12;
  if (total < headLen + 16) throw new Error('文件太短，不是 AuthSys 加密备份');
  const inFd = fs.openSync(src, 'r');
  const tmp = `${dst}.tmp`;
  let outFd = null;
  try {
    const head = Buffer.alloc(headLen);
    fs.readSync(inFd, head, 0, headLen, 0);
    if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('不是 AuthSys 加密备份（文件头不对）');
    const tag = Buffer.alloc(16);
    fs.readSync(inFd, tag, 0, 16, total - 16);
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      deriveKey(pass, head.subarray(MAGIC.length, MAGIC.length + 16)),
      head.subarray(MAGIC.length + 16),
    );
    decipher.setAuthTag(tag);
    outFd = fs.openSync(tmp, 'w', 0o600);
    const buf = Buffer.allocUnsafe(CHUNK);
    let pos = headLen;
    const end = total - 16;
    while (pos < end) {
      const n = fs.readSync(inFd, buf, 0, Math.min(CHUNK, end - pos), pos);
      if (n <= 0) break;
      fs.writeSync(outFd, decipher.update(buf.subarray(0, n)));
      pos += n;
    }
    try {
      fs.writeSync(outFd, decipher.final());
    } catch {
      throw new Error('解密失败：口令不对，或文件被改动过');
    }
  } catch (e) {
    if (outFd !== null) {
      fs.closeSync(outFd);
      outFd = null;
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* 没有临时文件 */
    }
    throw e;
  } finally {
    fs.closeSync(inFd);
    if (outFd !== null) fs.closeSync(outFd);
  }
  fs.renameSync(tmp, dst);
}

// ---------- 解密模式 ----------
const decryptSrc = opt('--decrypt', '');
if (decryptSrc) {
  if (!passphrase) {
    console.error('需要环境变量 BACKUP_PASSPHRASE（加密备份时用的口令）');
    process.exit(1);
  }
  const src = path.resolve(decryptSrc);
  const dst = path.resolve(opt('--out', src.replace(/\.enc$/, '') === src ? `${src}.dec` : src.replace(/\.enc$/, '')));
  try {
    decryptFile(src, dst, passphrase);
    console.log(`[backup] 已解密到 ${dst}`);
    process.exit(0);
  } catch (e) {
    console.error(`[backup] ${e.message}`);
    process.exit(1);
  }
}

// ---------- 备份 ----------
const dataDir = path.resolve(serverRoot, process.env.DATA_DIR || './data');
const dbPath = path.join(dataDir, 'authsys.db');
const outDir = path.resolve(serverRoot, opt('--dir', path.join(dataDir, 'backups')));
const keep = Math.max(1, parseInt(opt('--keep', '14'), 10) || 14);

if (!fs.existsSync(dbPath)) {
  console.error(`数据库不存在: ${dbPath}`);
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });

/**
 * 以 root 执行本脚本时（手动备份一般就是这样），新建的备份目录和文件属于 root：之后服务账号每天的自动备份
 * 写不进这个目录，也读不了 root 留下的 0600 文件，从此每晚都失败。所以退出前把备份目录里的东西都交还给数据目录的属主
 * （做法同 sign-key.mjs），以前留下的 root 文件也一并交还。挂在 exit 上：中途出错退出时已经建出来的也要交还。
 * 只处理数据目录里面的备份目录（--dir 指到别处的不动）；符号链接不跟、不改。不是 root 或者在 Windows 上，什么都不做。
 */
function giveBackupsToDataDirOwner() {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return;
  const rel = path.relative(dataDir, outDir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;
  let owner;
  try {
    owner = fs.statSync(dataDir);
  } catch {
    return;
  }
  if (owner.uid === 0) return;
  let changed = 0;
  const give = (p) => {
    const st = fs.lstatSync(p);
    if (st.uid !== owner.uid || st.gid !== owner.gid) {
      fs.lchownSync(p, owner.uid, owner.gid);
      changed++;
    }
  };
  const walk = (dir) => {
    give(dir);
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) give(p);
    }
  };
  try {
    walk(outDir);
    if (changed) console.log(`[backup] 以 root 执行：已把备份目录里 ${changed} 个文件 / 目录的属主改为数据目录的属主`);
  } catch (e) {
    console.error(
      `[backup] 警告：没能把备份目录交还给数据目录的属主（${e.message}）。服务账号的自动备份可能会失败，请手动 chown -R`,
    );
  }
}
process.on('exit', giveBackupsToDataDirOwner);

const ts = new Date();
ts.setMilliseconds(0);
const pad = (n) => String(n).padStart(2, '0');
const stampOf = (d) =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
const stamp = stampOf(ts);
const plainTarget = path.join(outDir, `authsys-${stamp}.db`);
if (fs.existsSync(plainTarget)) {
  console.error(`[backup] ${plainTarget} 已存在（同一秒内跑了两次，或是解密出来没删的文件），请稍后再试或先移走它`);
  process.exit(1);
}

// VACUUM INTO 产生一份一致的、不含 WAL 的独立副本；服务运行中也可以执行
const db = new DatabaseSync(dbPath, { readOnly: true });
db.exec(`VACUUM INTO '${plainTarget.replace(/'/g, "''")}'`);
// 备份库同样含全部卡密明文与口令哈希，只留给运行账号读
try {
  fs.chmodSync(plainTarget, 0o600);
} catch {
  /* Windows 上忽略 */
}
// 这一刻数据库引用着哪些资源文件
const liveBlobs = db
  .prepare(`SELECT DISTINCT blob_sha256 AS s FROM resources WHERE blob_sha256 <> ''`)
  .all()
  .map((r) => r.s);
db.close();

let target = plainTarget;
if (passphrase) {
  target = `${plainTarget}.enc`;
  encryptFile(plainTarget, target, passphrase);
  fs.unlinkSync(plainTarget);
}
console.log(`[backup] ${target} (${(fs.statSync(target).size / 1024).toFixed(1)} KB)${passphrase ? '，已加密' : ''}`);

// 密钥与 .env（签名私钥丢失 = 所有客户端失效；.env 里可能有 ADMIN_JWT_SECRET）。
// 不加密时：备份目录里没有或内容不同才复制。加密时：每次都用当前口令重新加密这几个小文件。
// 加密时不做「内容没变就跳过」（那需要在旁边留一份明文的摘要来比），原因有两个——
//   换了口令之后，数据库用新口令加密，这几个文件要是被跳过，就一直留着旧口令加密的版本，恢复时才发现签名密钥解不开；
//   摘要没有加盐，.env 的内容又大半是公开模板，拿到备份目录的人可以绕开口令的慢哈希，直接对着摘要猜 .env 里的口令和管理员密码。
for (const [src, name] of [
  [path.join(dataDir, 'server_sign_key.pem'), 'server_sign_key.pem'],
  [path.join(dataDir, 'server_sign_key.next.pem'), 'server_sign_key.next.pem'],
  [path.join(dataDir, 'jwt.secret'), 'jwt.secret'],
  [envFile, 'env'],
  [settingsFile, 'settings.env'], // 安装向导写的设置（可能含备份口令，所以同样加密）
]) {
  if (!fs.existsSync(src)) continue;
  const content = fs.readFileSync(src);
  if (passphrase) {
    encryptFile(src, path.join(outDir, `${name}.enc`), passphrase);
    const plain = path.join(outDir, name);
    if (fs.existsSync(plain)) {
      fs.unlinkSync(plain);
      console.log(`[backup] 已删除未加密的旧副本 ${name}`);
    }
    console.log(`[backup] 已复制 ${name}（加密）`);
  } else {
    const dst = path.join(outDir, name);
    if (fs.existsSync(dst) && content.equals(fs.readFileSync(dst))) continue;
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, 0o600);
    console.log(`[backup] 已复制 ${name}`);
  }
}

// 轮转：只保留最近 keep 份（加密与未加密的一起算）
const BACKUP_RE = /^authsys-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db(\.enc)?$/;
const backups = fs
  .readdirSync(outDir)
  .filter((f) => BACKUP_RE.test(f))
  .sort();
for (const f of backups.slice(0, Math.max(0, backups.length - keep))) {
  fs.unlinkSync(path.join(outDir, f));
  console.log(`[backup] 删除旧备份 ${f}`);
}
const kept = backups.slice(Math.max(0, backups.length - keep));

// 资源文件：复制还没有的；manifest 记每个文件「最后一次被数据库引用是哪次备份」，早于最老一份保留备份的就没人需要了
const resSrc = path.join(dataDir, 'resources'),
  resDst = path.join(outDir, 'resources');
const manifestPath = path.join(resDst, 'manifest.json');
let manifest = {};
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch {
  /* 第一次 */
}
if (liveBlobs.length || Object.keys(manifest).length) {
  fs.mkdirSync(resDst, { recursive: true });
  let copied = 0,
    missing = 0;
  for (const sha of liveBlobs) {
    if (!/^[0-9a-f]{64}$/.test(sha)) continue;
    const from = path.join(resSrc, sha),
      to = path.join(resDst, sha);
    if (!fs.existsSync(from)) {
      missing++;
      console.error(`[backup] 警告：资源内容文件不存在 ${from}`);
      continue;
    }
    if (!fs.existsSync(to) || fs.statSync(to).size !== fs.statSync(from).size) {
      fs.copyFileSync(from, `${to}.tmp`);
      fs.renameSync(`${to}.tmp`, to);
      copied++;
    }
    manifest[sha] = ts.getTime();
  }
  const m = BACKUP_RE.exec(kept[0] ?? '');
  const oldestKept = m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : ts.getTime();
  let pruned = 0;
  for (const [sha, lastSeen] of Object.entries(manifest)) {
    if (typeof lastSeen === 'number' && lastSeen >= oldestKept) continue;
    try {
      fs.unlinkSync(path.join(resDst, sha));
    } catch {
      /* 已经没了 */
    }
    delete manifest[sha];
    pruned++;
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  console.log(
    `[backup] 资源文件：共 ${liveBlobs.length} 个，新复制 ${copied} 个${pruned ? `，清理 ${pruned} 个` : ''}${missing ? `，缺失 ${missing} 个` : ''}`,
  );
}

console.log(`[backup] 完成，目录内保留 ${kept.length} 份。`);
// 解密命令写全路径（node、本脚本、备份文件）：在哪个目录执行都能用，没有全局 node 的一键安装也能用
const q = (s) => (/\s/.test(s) ? `"${s}"` : s);
console.log(
  passphrase
    ? `[backup] 恢复：先解密 ${q(process.execPath)} ${q(fileURLToPath(import.meta.url))} --decrypt ${q(target)}（在备份目录里得到 .db；密钥与 env 同样解密），再按下一行操作`
    : '[backup] 提示：没有设置 BACKUP_PASSPHRASE，备份是明文的（含全部卡密）。备份要拷到别处时建议设置。',
);
console.log(
  `[backup] 恢复：停止服务 → 把备份的 .db 复制为 ${dbPath}（删除同目录的 .db-wal / .db-shm）→ 把备份目录里的 resources/ 复制为 ${resSrc} → 启动服务`,
);
