/**
 * 服务端密码学实现 —— 与 docs/PROTOCOL.md 严格对应
 *  - 服务端长期 ECDSA P-256 签名密钥（持久化到 data/server_sign_key.pem）
 *  - 握手：临时 ECDH P-256 + HKDF-SHA256 派生会话密钥
 *  - 信封：AES-256-GCM，AAD = session_id
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const CURVE = 'prime256v1';

// ---------- 服务端签名密钥 ----------

let signPrivateKey: crypto.KeyObject;
let signPublicKeyRaw: Buffer; // 65 字节非压缩点
/** 备用签名密钥的公钥（只用来展示给管理员内置进客户端；服务端始终用当前密钥签名） */
let signPublicKeyNextRaw: Buffer | null = null;

function rawPublicKeyOf(priv: crypto.KeyObject): Buffer {
  const jwk = crypto.createPublicKey(priv).export({ format: 'jwk' }) as { x: string; y: string };
  return Buffer.concat([Buffer.from([0x04]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
}

export function loadOrCreateSignKey(): void {
  if (fs.existsSync(config.signKeyPath)) {
    const pem = fs.readFileSync(config.signKeyPath, 'utf8');
    signPrivateKey = crypto.createPrivateKey(pem);
  } else {
    // 数据目录里有备用密钥或退役密钥，却没有当前密钥——这不是首次启动，是密钥文件丢了（转正做到一半、恢复备份漏了文件）。
    // 这时悄悄生成一把新的，已发布的客户端内置的两把公钥都对不上，全部登录不了，而且没人知道为什么。宁可不启动
    const dir = path.dirname(config.signKeyPath);
    const leftovers = fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((f) => /^server_sign_key\.(next|retired-.*)\.pem$/.test(f))
      : [];
    if (leftovers.length) {
      throw new Error(
        `找不到当前签名密钥 ${config.signKeyPath}，但目录里有 ${leftovers.join('、')}：密钥文件丢了。请从备份恢复 server_sign_key.pem；` +
          '确实要把备用密钥转正，执行 npm run sign-key -- promote。（不会自动生成新密钥：那样已发布的客户端全部无法登录）',
      );
    }
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: CURVE });
    signPrivateKey = privateKey;
    fs.writeFileSync(config.signKeyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, {
      mode: 0o600,
    });
    console.log(`[init] 已生成服务端签名密钥: ${config.signKeyPath}`);
  }
  signPublicKeyRaw = rawPublicKeyOf(signPrivateKey);
  signPublicKeyNextRaw = null;
  if (fs.existsSync(config.signKeyNextPath)) {
    try {
      signPublicKeyNextRaw = rawPublicKeyOf(crypto.createPrivateKey(fs.readFileSync(config.signKeyNextPath, 'utf8')));
    } catch (e) {
      console.warn(`[安全] 备用签名密钥读不出来（${config.signKeyNextPath}）：${(e as Error).message}`);
    }
  }
}

/** 备用签名公钥（没有备用密钥时为 null） */
export function getNextSignPublicKeyB64(): string | null {
  return signPublicKeyNextRaw ? signPublicKeyNextRaw.toString('base64') : null;
}

export function getSignPublicKeyB64(): string {
  return signPublicKeyRaw.toString('base64');
}

/**
 * 生成备用签名密钥（后台「系统设置」页的按钮；与 scripts/sign-key.mjs standby 做的事一样，但当场生效，不用重启）。
 * 只是多放一把钥匙，不影响任何已发布的客户端。数据目录里已经有备用密钥文件时返回 null，不覆盖。
 */
export function createStandbySignKey(): string | null {
  if (fs.existsSync(config.signKeyNextPath)) return null;
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: CURVE });
  fs.writeFileSync(config.signKeyNextPath, privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, {
    mode: 0o600,
    flag: 'wx',
  });
  signPublicKeyNextRaw = rawPublicKeyOf(privateKey);
  return signPublicKeyNextRaw.toString('base64');
}

/**
 * 备用密钥转正（与 scripts/sign-key.mjs promote 做的事一样，当场生效）。
 * 之后的握手用新密钥签名：只内置了旧公钥的客户端握手失败，内置了两把的不受影响；已经建立的会话照常用（会话密钥早已协商好）。
 * 原来的当前密钥另存为 server_sign_key.retired-<时间>.pem。没有备用密钥时返回 null。
 */
export function promoteStandbySignKey(): { retired: string } | null {
  if (!fs.existsSync(config.signKeyNextPath)) return null;
  // 先确认备用密钥读得出来、确实是 P-256，再动当前密钥
  const nextKey = crypto.createPrivateKey(fs.readFileSync(config.signKeyNextPath, 'utf8'));
  if (nextKey.asymmetricKeyType !== 'ec' || nextKey.asymmetricKeyDetails?.namedCurve !== CURVE)
    throw new Error('备用密钥不是 P-256 私钥');
  const nextRaw = rawPublicKeyOf(nextKey);
  const dir = path.dirname(config.signKeyPath);
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  let retired = path.join(dir, `server_sign_key.retired-${stamp}.pem`);
  for (let i = 2; fs.existsSync(retired); i++) retired = path.join(dir, `server_sign_key.retired-${stamp}-${i}.pem`);
  // 与脚本同样的顺序：先给当前密钥留一份副本，再用一次改名把备用密钥换上去——中间断了也不会出现「没有当前密钥」
  fs.copyFileSync(config.signKeyPath, retired, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(retired, 0o600);
  fs.renameSync(config.signKeyNextPath, config.signKeyPath);
  signPrivateKey = nextKey;
  signPublicKeyRaw = nextRaw;
  signPublicKeyNextRaw = null;
  return { retired: path.basename(retired) };
}

/** ECDSA P-256 / SHA-256，输出 raw r||s 64 字节 */
function signMessage(message: string): Buffer {
  return crypto.sign('sha256', Buffer.from(message, 'utf8'), {
    key: signPrivateKey,
    dsaEncoding: 'ieee-p1363',
  });
}

// ---------- 握手 ----------

export interface HandshakeResult {
  sessionId: string;
  serverPubB64: string;
  serverNonceB64: string;
  ts: number;
  sigB64: string;
  sessionKey: Buffer;
}

/** 握手签名覆盖的串（PROTOCOL.md §2）。公钥与 nonce 用报文里的 Base64 原文 */
function handshakeMessage(
  appId: string,
  clientPubB64: string,
  clientNonceB64: string,
  serverPubB64: string,
  serverNonceB64: string,
  sessionId: string,
  ts: number,
): string {
  return [
    'AUTHSYS-HS-V1',
    appId,
    clientPubB64,
    clientNonceB64,
    serverPubB64,
    serverNonceB64,
    sessionId,
    String(ts),
  ].join('|');
}

/** 会话密钥：HKDF-SHA256(ikm = ECDH 共享密钥, salt = client_nonce || server_nonce, info = "AUTHSYS-V1-" + app_id)，32 字节 */
function deriveSessionKey(shared: Buffer, clientNonce: Buffer, serverNonce: Buffer, appId: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      shared,
      Buffer.concat([clientNonce, serverNonce]),
      Buffer.from('AUTHSYS-V1-' + appId, 'utf8'),
      32,
    ),
  );
}

export function performHandshake(appId: string, clientPubB64: string, clientNonceB64: string): HandshakeResult {
  const clientPub = Buffer.from(clientPubB64, 'base64');
  const clientNonce = Buffer.from(clientNonceB64, 'base64');
  if (clientPub.length !== 65 || clientPub[0] !== 0x04) throw new Error('bad client_pub');
  if (clientNonce.length !== 16) throw new Error('bad client_nonce');

  const ecdh = crypto.createECDH(CURVE);
  ecdh.generateKeys();
  const serverPub = ecdh.getPublicKey(); // 65 字节非压缩
  const shared = ecdh.computeSecret(clientPub); // 32 字节大端 X 坐标，非法点会抛错

  const serverNonce = crypto.randomBytes(16);
  const sessionId = crypto.randomBytes(16).toString('hex');
  const ts = Date.now();

  const sessionKey = deriveSessionKey(shared, clientNonce, serverNonce, appId);

  const serverPubB64 = serverPub.toString('base64');
  const serverNonceB64 = serverNonce.toString('base64');
  const msg = handshakeMessage(appId, clientPubB64, clientNonceB64, serverPubB64, serverNonceB64, sessionId, ts);
  const sig = signMessage(msg);

  return { sessionId, serverPubB64, serverNonceB64, ts, sigB64: sig.toString('base64'), sessionKey };
}

// ---------- 信封 ----------

export interface Envelope {
  iv: string;
  data: string;
}

/**
 * 信封的 AAD = `session_id|方向|接口名`（请求方向 c2s，响应方向 s2c），详见 PROTOCOL.md §3。服务端与 SDK 两边必须一致。
 * - 带方向 —— 中间人不能把客户端自己的请求密文当响应回给它。
 * - 带接口名 —— 接口只由 URL 路径决定、不在认证范围内的话，改一下路径就能把一条合法密文换个意思执行
 *   （心跳改发到 /report 就把这张卡封了；login 改发到 /update 让客户端把「检查更新」的成功响应当成登录成功）。
 *   带上之后，请求密文只在它本来要去的接口上解得开，响应密文也只在发起该接口的调用里解得开。
 */
const AAD_C2S = '|c2s|';
const AAD_S2C = '|s2c|';

function seal(aad: string, key: Buffer, plaintext: object): Envelope {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const pt = Buffer.from(JSON.stringify(plaintext), 'utf8');
  const ct = Buffer.concat([cipher.update(pt), cipher.final(), cipher.getAuthTag()]);
  return { iv: iv.toString('base64'), data: ct.toString('base64') };
}

/**
 * 信封解开了、认证也过了，但明文超过上限。带着 seq / ts 抛出，调用方照常做防重放检查后回一条加密的「参数错误」——
 * 解密前按长度直接拒绝的话，路由只能当成「会话无效」回复，客户端于是白白重握手、重登一轮。
 */
export class EnvelopeTooLargeError extends Error {
  constructor(
    readonly seq: unknown,
    readonly ts: unknown,
  ) {
    super('envelope too large');
  }
}

function open(aad: string, key: Buffer, env: Envelope): unknown {
  const iv = Buffer.from(env.iv, 'base64');
  const data = Buffer.from(env.data, 'base64');
  if (iv.length !== 12 || data.length < 16) throw new Error('bad envelope');
  const tag = data.subarray(data.length - 16);
  const ct = data.subarray(0, data.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  if (pt.length > config.maxPlaintextBytes + 1024) {
    // 密文长度本身有上限（路由的 envelopeSchema），解一次、读出 seq 的开销是有界的
    let head: { seq?: unknown; ts?: unknown } = {};
    try {
      head = JSON.parse(pt.toString('utf8'), dropProtoKeys) as typeof head;
    } catch {
      /* 不是 JSON：按没有 seq 处理 */
    }
    throw new EnvelopeTooLargeError(head?.seq, head?.ts);
  }
  return JSON.parse(pt.toString('utf8'), dropProtoKeys); // 信封里的客户端参数同样丢弃 __proto__（只过滤明文 JSON 解析器不够）
}

export function sealEnvelope(sessionId: string, key: Buffer, endpoint: string, plaintext: object): Envelope {
  return seal(sessionId + AAD_S2C + endpoint, key, plaintext);
}

export function openEnvelope(sessionId: string, key: Buffer, endpoint: string, env: Envelope): unknown {
  return open(sessionId + AAD_C2S + endpoint, key, env);
}

/** JSON.parse 的 reviver：丢弃 __proto__ 与 constructor.prototype 键（原型污染；客户端 params 会原样进云函数沙箱） */
export function dropProtoKeys(k: string, v: unknown): unknown {
  return k === '__proto__' ||
    (k === 'constructor' && v !== null && typeof v === 'object' && 'prototype' in (v as object))
    ? undefined
    : v;
}

// ---------- 其他 ----------

export function randomCardKey(prefix: string, groups = 4, groupLen = 4): string {
  // 去掉易混淆字符 0/O/1/I
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const parts: string[] = [];
  for (let g = 0; g < groups; g++) {
    let s = '';
    const bytes = crypto.randomBytes(groupLen);
    for (let i = 0; i < groupLen; i++) s += alphabet[bytes[i] % alphabet.length];
    parts.push(s);
  }
  return (prefix ? prefix.toUpperCase() + '-' : '') + parts.join('-');
}
