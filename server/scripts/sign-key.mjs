#!/usr/bin/env node
/**
 * AuthSys 服务端签名密钥管理（密钥轮换）。
 *
 *   node scripts/sign-key.mjs show       打印当前公钥与备用公钥
 *   node scripts/sign-key.mjs standby    生成备用密钥 server_sign_key.next.pem（已存在则只打印它的公钥）
 *   node scripts/sign-key.mjs promote    备用密钥转正：当前密钥改名为 server_sign_key.retired-<时间>.pem，备用密钥成为当前密钥
 *
 * 用法：客户端把「当前公钥 + 备用公钥」两把都内置进去（握手签名能被任何一把验过就算通过）。
 * 当前私钥丢失或泄露时执行 promote 并重启服务端——内置了两把公钥的客户端不用重新发版就能继续握手；
 * 之后再执行 standby 生成新的备用密钥，随下一个客户端版本发出去。
 *
 * 备用私钥建议另存一份到这台服务器以外的地方：它和当前私钥放在同一个目录时，目录整个丢了或泄露了，两把是一起没的。
 * 环境变量 DATA_DIR 与服务端一致（默认 ./data，相对 server 目录）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 读取 .env（与服务端相同规则，已存在的环境变量优先）
const envFile = path.join(serverRoot, '.env');
if (fs.existsSync(envFile)) {
  for (const raw of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))))
      val = val.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

const dataDir = path.resolve(serverRoot, process.env.DATA_DIR || './data');
const curPath = path.join(dataDir, 'server_sign_key.pem');
const nextPath = path.join(dataDir, 'server_sign_key.next.pem');

/** 私钥 PEM → 65 字节非压缩公钥的 Base64（与服务端 getSignPublicKeyB64 一致） */
function pubOf(file) {
  const priv = crypto.createPrivateKey(fs.readFileSync(file, 'utf8'));
  if (priv.asymmetricKeyType !== 'ec' || priv.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    throw new Error(`${file} 不是 P-256 私钥`);
  const jwk = crypto.createPublicKey(priv).export({ format: 'jwk' });
  return Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x, 'base64url'),
    Buffer.from(jwk.y, 'base64url'),
  ]).toString('base64');
}
/**
 * 以 root 执行本脚本时，新写的文件属于 root、权限 0600，服务账号读不了：备用公钥在后台显示不出来，转正之后服务端直接起不来。
 * 所以把文件交给数据目录的属主。不是 root 或者在 Windows 上，什么都不做。
 */
function giveToDataDirOwner(file) {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return;
  const st = fs.statSync(dataDir);
  if (st.uid !== 0) {
    fs.chownSync(file, st.uid, st.gid);
    console.log(`（以 root 执行：已把 ${path.basename(file)} 的属主改为数据目录的属主）`);
  }
}
function show() {
  console.log(`当前公钥: ${fs.existsSync(curPath) ? pubOf(curPath) : '(还没有，服务端首次启动时生成)'}`);
  console.log(`备用公钥: ${fs.existsSync(nextPath) ? pubOf(nextPath) : '(没有，执行 standby 生成)'}`);
}

const cmd = process.argv[2];
try {
  if (cmd === 'show') {
    show();
  } else if (cmd === 'standby') {
    if (fs.existsSync(nextPath)) {
      console.log(`备用密钥已存在: ${nextPath}`);
    } else {
      fs.mkdirSync(dataDir, { recursive: true });
      const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      fs.writeFileSync(nextPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
      giveToDataDirOwner(nextPath);
      console.log(`已生成备用密钥: ${nextPath}`);
      console.log('请把这个文件另存一份到这台服务器以外的地方；重启服务端后，后台「系统设置」页会显示备用公钥。');
    }
    show();
  } else if (cmd === 'promote') {
    if (!fs.existsSync(nextPath)) {
      console.error(`没有备用密钥（${nextPath}）。先执行 standby，并确认已发布的客户端内置了它的公钥。`);
      process.exit(1);
    }
    pubOf(nextPath); // 先确认备用密钥读得出来，再动当前密钥
    if (fs.existsSync(curPath)) {
      const d = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      const retired = path.join(dataDir, `server_sign_key.retired-${stamp}.pem`);
      // 先给当前密钥留一份副本，再用一次改名把备用密钥换上去。不能做成「当前改名走 → 备用改名来」两步：
      // 中间断了就没有当前密钥，服务端下次启动会生成一把全新的，所有客户端失效
      fs.copyFileSync(curPath, retired, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(retired, 0o600);
      giveToDataDirOwner(retired);
      console.log(`原当前密钥已另存: ${retired}（确认不再需要后自行删除；泄露的密钥请直接删掉）`);
    }
    giveToDataDirOwner(nextPath);
    fs.renameSync(nextPath, curPath);
    console.log(
      '备用密钥已转正。现在**重启服务端**；只内置了旧公钥的客户端从此握手失败（签名校验不通过），内置了两把的不受影响。',
    );
    console.log('接着执行 standby 生成新的备用密钥，随下一个客户端版本发出去。');
    show();
  } else {
    console.log('用法：node scripts/sign-key.mjs <show | standby | promote>');
    process.exit(cmd ? 1 : 0);
  }
} catch (e) {
  console.error(`失败：${e.message}`);
  process.exit(1);
}
