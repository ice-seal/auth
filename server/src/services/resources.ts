/**
 * 资源文件下发：
 * 管理员按应用上传文件（DLL、图片、配置包…），客户端登录后按名字取元数据（大小、MD5）和一次性下载地址，
 * 再明文 GET 下载。MD5 走加密通道，下载走明文，所以下载内容被篡改客户端能发现。
 *
 * 文件内容放在磁盘上（<数据目录>/resources/<内容的 SHA-256>），数据库只存元数据和这个哈希，下载用流。
 * 内容不存 SQLite 的 BLOB：那样库和每一份备份都跟着文件变大，每次下载要把整个文件读进内存。
 * - 按内容寻址：同样的内容只存一份，复制应用只复制行；行没了（删除、替换、删应用级联）由 sweepResourceBlobs 清掉文件。
 * - 备份脚本会把 resources 目录一起带走；单个文件上限仍是 config.resourceMaxMb。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { one, all, run, type ResourceRow } from '../db.js';
import { ApiError, E } from '../errors.js';

export const RESOURCE_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
const TOKEN_TTL_MS = 5 * 60 * 1000;

export type ResourceMeta = Omit<ResourceRow, 'blob_sha256'>;
const META_COLS = 'id, app_id, name, filename, size, md5, content_type, enabled, remark, created_at, updated_at';

export function listResources(appId: string): ResourceMeta[] {
  return all<ResourceMeta>(`SELECT ${META_COLS} FROM resources WHERE app_id = ? ORDER BY name`, appId);
}

function getResourceMeta(appId: string, name: string): ResourceMeta | undefined {
  return one<ResourceMeta>(`SELECT ${META_COLS} FROM resources WHERE app_id = ? AND name = ?`, appId, name);
}

export function getResourceMetaById(appId: string, id: number): ResourceMeta | undefined {
  return one<ResourceMeta>(`SELECT ${META_COLS} FROM resources WHERE app_id = ? AND id = ?`, appId, id);
}

// ---------- 磁盘上的内容 ----------

const BLOB_DIR = path.join(config.dataDir, 'resources');
const SHA_RE = /^[0-9a-f]{64}$/;
const TMP_RE = /\.tmp-[0-9a-f]{12}$/;

function blobPath(sha: string): string {
  return path.join(BLOB_DIR, sha);
}

/** 把内容写到磁盘（已有同样内容就不重写），返回它的 SHA-256。先写临时文件再改名，不会留下写了一半的文件 */
function storeBlob(content: Buffer): string {
  const sha = crypto.createHash('sha256').update(content).digest('hex');
  const dst = blobPath(sha);
  try {
    if (fs.statSync(dst).size === content.length) return sha;
  } catch {
    /* 还没有 */
  }
  fs.mkdirSync(BLOB_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${dst}.tmp-${crypto.randomBytes(6).toString('hex')}`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, dst);
  return sha;
}

/** 资源内容所在的文件与大小；行不存在、文件丢了（数据目录没恢复全）返回 undefined */
export function getResourceFile(id: number): { path: string; size: number } | undefined {
  const r = one<{ blob_sha256: string }>('SELECT blob_sha256 FROM resources WHERE id = ?', id);
  if (!r) return undefined;
  const sha = r.blob_sha256;
  if (!SHA_RE.test(sha)) return undefined;
  const p = blobPath(sha);
  try {
    const st = fs.statSync(p);
    return st.isFile() ? { path: p, size: st.size } : undefined;
  } catch {
    console.error(`[资源] 资源 ${id} 的内容文件不存在：${p}（数据目录里的 resources 子目录是否恢复全了？）`);
    return undefined;
  }
}

/** 删掉没有任何行引用的内容文件，以及一小时前遗留的临时文件；返回删了几个 */
export function sweepResourceBlobs(): number {
  let names: string[];
  try {
    names = fs.readdirSync(BLOB_DIR);
  } catch {
    return 0;
  }
  const used = new Set(
    all<{ blob_sha256: string }>('SELECT DISTINCT blob_sha256 FROM resources').map((r) => r.blob_sha256),
  );
  let n = 0;
  for (const name of names) {
    const p = path.join(BLOB_DIR, name);
    try {
      if (SHA_RE.test(name)) {
        if (used.has(name)) continue;
      } else if (TMP_RE.test(name)) {
        if (Date.now() - fs.statSync(p).mtimeMs < 3600_000) continue;
      } else {
        continue; // 不认识的文件不碰
      }
      fs.unlinkSync(p);
      n++;
    } catch {
      /* 被占用或已经没了，下次再说 */
    }
  }
  return n;
}

/** 新建或替换文件内容（同名即覆盖），返回元数据 */
export function putResource(
  appId: string,
  name: string,
  filename: string | undefined,
  contentType: string | undefined,
  content: Buffer,
  remark: string | undefined,
): ResourceMeta {
  const md5 = crypto.createHash('md5').update(content).digest('hex');
  const sha = storeBlob(content);
  const now = Date.now();
  const existing = getResourceMeta(appId, name);
  if (existing) {
    // 替换内容：没传的元数据（文件名 / 类型 / 说明）保持原样
    run(
      `UPDATE resources SET filename=COALESCE(?, filename), size=?, md5=?, content_type=COALESCE(?, content_type), blob_sha256=?, remark=COALESCE(?, remark), updated_at=? WHERE id=?`,
      filename ?? null,
      content.length,
      md5,
      contentType ?? null,
      sha,
      remark ?? null,
      now,
      existing.id,
    );
    sweepResourceBlobs(); // 旧内容没人用了就删掉
    return getResourceMetaById(appId, existing.id)!;
  }
  const r = run(
    `INSERT INTO resources (app_id, name, filename, size, md5, content_type, blob_sha256, enabled, remark, created_at, updated_at) VALUES (?,?,?,?,?,?,?,1,?,?,?)`,
    appId,
    name,
    filename ?? name,
    content.length,
    md5,
    contentType ?? 'application/octet-stream',
    sha,
    remark ?? '',
    now,
    now,
  );
  return getResourceMetaById(appId, Number(r.lastInsertRowid))!;
}

export function deleteResource(id: number): void {
  run('DELETE FROM resources WHERE id = ?', id);
  sweepResourceBlobs();
}

// ---------- 一次性下载令牌（内存，5 分钟；服务重启即失效，客户端重新取即可） ----------

interface DownloadToken {
  resourceId: number;
  appId: string;
  expiresAt: number;
  uses: number;
}
const tokens = new Map<string, DownloadToken>();

function issueDownloadToken(meta: ResourceMeta): { token: string; expires_at: number } {
  // 顺手清理过期的
  const now = Date.now();
  if (tokens.size > 1000) for (const [k, v] of tokens) if (v.expiresAt <= now) tokens.delete(k);
  const token = crypto.randomBytes(24).toString('base64url');
  const expiresAt = now + TOKEN_TTL_MS;
  tokens.set(token, { resourceId: meta.id, appId: meta.app_id, expiresAt, uses: 0 });
  return { token, expires_at: expiresAt };
}

/** 一枚令牌在有效期内最多下载这么多次（够断点重试，挡住拿着一枚令牌反复拉大文件） */
const TOKEN_MAX_USES = 5;

/** 令牌有效则返回元数据 + 内容文件（令牌 5 分钟内可重复使用最多 TOKEN_MAX_USES 次，便于客户端断点重试） */
export function resolveDownloadToken(
  token: string,
): { meta: ResourceMeta; file: { path: string; size: number } } | undefined {
  const t = tokens.get(token);
  if (!t) return undefined;
  if (t.expiresAt <= Date.now() || t.uses >= TOKEN_MAX_USES) {
    tokens.delete(token);
    return undefined;
  }
  t.uses++;
  const meta = getResourceMetaById(t.appId, t.resourceId);
  if (!meta || !meta.enabled) {
    tokens.delete(token);
    return undefined;
  }
  const file = getResourceFile(meta.id);
  if (!file) return undefined;
  return { meta, file };
}

/** 客户端按名取资源：元数据 + 下载地址 */
export function clientResource(appId: string, name: string) {
  const meta = getResourceMeta(appId, name);
  if (!meta || !meta.enabled) throw new ApiError(E.RESOURCE_NOT_FOUND);
  const t = issueDownloadToken(meta);
  return {
    name: meta.name,
    filename: meta.filename,
    size: meta.size,
    md5: meta.md5,
    content_type: meta.content_type,
    updated_at: meta.updated_at,
    url: `/api/v1/resource/${t.token}`,
    expires_at: t.expires_at,
  };
}
