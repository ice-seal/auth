/**
 * 会话快照：正常关机时把在线会话写进数据库，下次启动读回来，重启 / 升级时在线客户端不会集体掉线。
 *
 * - 只在**正常关机**时写（SIGINT / SIGTERM / SIGBREAK / IPC 的 'shutdown' 消息，见 index.ts）。进程崩溃、被强杀时没有快照，
 *   会话全部失效：客户端收到 1009 后重新握手登录。不做周期性快照——那样恢复出来的 seq 会比真实的旧，
 *   崩溃前几秒内被抓到的密文就能重放一次。
 * - 快照一次性：开始对外服务后就删掉（discardSnapshot），旧快照不会被第二次用上。
 * - 快照里有会话密钥，和卡密明文一样只在数据目录里（数据库文件 600）。
 */
import { all, db, transaction } from './db.js';
import { exportSessions, importSession, type Session } from './session.js';

const SNAPSHOT_VERSION = 1;
/** 停机超过这么久就不恢复：客户端早已各自判掉线并重新握手，旧会话只是白占名额 */
const MAX_SNAPSHOT_AGE_MS = 10 * 60_000;

// 表 saved_sessions 在 db/schema.ts 里建

interface SavedSession extends Omit<Session, 'key'> {
  v: number;
  key: string;
}

/** 关机时调用：保存当前在线（已登录、未过期）的会话，返回条数 */
export function saveSessions(now = Date.now()): number {
  const list = exportSessions(now);
  transaction(() => {
    db.exec('DELETE FROM saved_sessions');
    const ins = db.prepare('INSERT INTO saved_sessions (id, saved_at, data) VALUES (?, ?, ?)');
    for (const s of list) {
      const { key, ...rest } = s;
      const saved: SavedSession = { ...rest, v: SNAPSHOT_VERSION, key: key.toString('base64') };
      ins.run(s.id, now, JSON.stringify(saved));
    }
  });
  return list.length;
}

/** 开始对外服务之后调用：快照只用一次（会话密钥不留在库里；之后的重启要用新的快照） */
export function discardSnapshot(): void {
  db.exec('DELETE FROM saved_sessions');
}

function isStr(v: unknown): v is string {
  return typeof v === 'string';
}
function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v);
}

/**
 * 启动时调用：恢复快照里的会话，返回恢复的条数。快照本身先留着，等端口监听成功后由 discardSnapshot() 删掉。
 * 读完立刻删的话，之后如果启动失败（比如端口还被占着）、进程管理器再拉起来一次，快照已经没了，
 * 在线的客户端全部要重新登录——而这次重试本来什么请求都还没处理过，快照完全可以再用。
 */
export function restoreSessions(now = Date.now()): number {
  const rows = all<{ id: string; saved_at: number; data: string }>('SELECT id, saved_at, data FROM saved_sessions');
  let n = 0;
  for (const row of rows) {
    if (now - row.saved_at > MAX_SNAPSHOT_AGE_MS || row.saved_at > now + 60_000) continue;
    let o: Partial<SavedSession>;
    try {
      o = JSON.parse(row.data) as Partial<SavedSession>;
    } catch {
      continue;
    }
    if (o.v !== SNAPSHOT_VERSION || !isStr(o.id) || o.id !== row.id || !isStr(o.appId) || !isStr(o.key) || !isStr(o.ip))
      continue;
    if (
      !isInt(o.createdAt) ||
      !isInt(o.lastSeq) ||
      !isInt(o.heartbeatInterval) ||
      o.lastSeq < 0 ||
      o.heartbeatInterval <= 0
    )
      continue;
    const key = Buffer.from(o.key, 'base64');
    if (key.length !== 32) continue;
    const cardKey = isStr(o.cardKey) ? o.cardKey : null;
    const trial = o.trial === true;
    if (!cardKey && !trial) continue;
    const kickedCode = isInt(o.kickedCode) ? o.kickedCode : null;
    const ok = importSession({
      id: o.id,
      appId: o.appId,
      key,
      ip: o.ip,
      createdAt: o.createdAt,
      lastSeen: now, // 停机的这段时间不算客户端的
      lastSeq: o.lastSeq,
      cardKey,
      trial,
      hwid: isStr(o.hwid) ? o.hwid : null,
      version: isStr(o.version) ? o.version : null,
      heartbeatInterval: o.heartbeatInterval,
      kickedCode,
      kickedAt: kickedCode === null ? null : now,
    });
    if (ok) n++;
  }
  return n;
}
