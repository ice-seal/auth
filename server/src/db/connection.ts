/**
 * 数据库连接、查询辅助、事务。其它模块从 ../db.js 导入（那里统一转出）。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { config } from '../config.js';

export const db = new DatabaseSync(config.dbPath);
// 等锁 5 秒（默认 0：别的进程——备份、命令行工具——拿着写锁时立刻 SQLITE_BUSY）
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_mode = WAL;');
// 数据库里有全部卡密明文与口令哈希，收紧到只有运行账号可读（Windows 上 chmod 基本不起作用，忽略失败）
export function tightenDataPermissions(): void {
  for (const [p, mode] of [
    [config.dataDir, 0o700],
    [config.dbPath, 0o600],
    [config.dbPath + '-wal', 0o600],
    [config.dbPath + '-shm', 0o600],
  ] as const) {
    try {
      if (fs.existsSync(p)) fs.chmodSync(p, mode);
    } catch {
      /* 忽略 */
    }
  }
}
tightenDataPermissions();
db.exec('PRAGMA foreign_keys = ON;');

// ---------- 查询辅助 ----------

export function one<T>(sql: string, ...args: unknown[]): T | undefined {
  return db.prepare(sql).get(...(args as never[])) as T | undefined;
}
export function all<T>(sql: string, ...args: unknown[]): T[] {
  return db.prepare(sql).all(...(args as never[])) as unknown as T[];
}
export function run(sql: string, ...args: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint } {
  return db.prepare(sql).run(...(args as never[]));
}
export function count(sql: string, ...args: unknown[]): number {
  return one<{ c: number }>(sql, ...args)?.c ?? 0;
}
let txDepth = 0;
/** 事务；可嵌套（内层用 SAVEPOINT），任一层抛错整体回滚到该层起点 */
export function transaction<T>(fn: () => T): T {
  if (txDepth > 0) {
    const sp = `tx_sp_${txDepth}`;
    db.exec(`SAVEPOINT ${sp}`);
    txDepth++;
    try {
      const r = fn();
      db.exec(`RELEASE ${sp}`);
      txDepth--;
      return r;
    } catch (e) {
      db.exec(`ROLLBACK TO ${sp}`);
      db.exec(`RELEASE ${sp}`);
      txDepth--;
      throw e;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  txDepth = 1;
  try {
    const r = fn();
    db.exec('COMMIT');
    txDepth = 0;
    flushAfterTransaction();
    return r;
  } catch (e) {
    // 磁盘写满、I/O 错误这类情况下 SQLite 已经自己回滚了，这里再 ROLLBACK 会抛「没有活动的事务」。
    // 不接住那个异常的话 txDepth 永远停在 1：之后所有事务都走 SAVEPOINT 分支、不再真正开事务，事务后的收尾动作也不再执行，
    // 原来的错误还会被这个新错误盖掉
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已经回滚过了 */
    }
    txDepth = 0;
    flushAfterTransaction();
    throw e;
  }
}

/** 排在当前最外层事务后面的收尾动作（见 afterTransaction） */
const afterTx: Array<() => void> = [];
function flushAfterTransaction(): void {
  for (const fn of afterTx.splice(0)) {
    try {
      fn();
    } catch {
      /* 收尾动作失败不影响主流程 */
    }
  }
}
/** 等最外层事务结束（提交或回滚都算）之后再执行 fn；不在事务里就立刻执行。用来写「事务回滚了也要留下」的记录 */
export function afterTransaction(fn: () => void): void {
  if (txDepth === 0) fn();
  else afterTx.push(fn);
}
