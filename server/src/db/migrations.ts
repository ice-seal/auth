/**
 * 数据库结构的版本管理。
 *
 * 全新的库由 schema.ts 一次建成当前结构。之后每改一次结构，在 MIGRATIONS 末尾加一条，已有的库在启动时自动升上来。
 */
import { db, transaction } from './connection.js';
import { applyBaseSchema } from './schema.js';

const BUILTIN_CARD_TYPES: { key: string; name: string; seconds: number | null; price: number }[] = [
  { key: 'hour', name: '小时卡', seconds: 3600, price: 100 },
  { key: 'day', name: '天卡', seconds: 86400, price: 500 },
  { key: 'week', name: '周卡', seconds: 7 * 86400, price: 2000 },
  { key: 'month', name: '月卡', seconds: 30 * 86400, price: 5000 },
  { key: 'quarter', name: '季卡', seconds: 90 * 86400, price: 12000 },
  { key: 'year', name: '年卡', seconds: 365 * 86400, price: 30000 },
  { key: 'permanent', name: '永久卡', seconds: null, price: 60000 },
];

/** 基线：还没有任何迁移时，schema.ts 建出来的就是这一版 */
const BASE_SCHEMA_VERSION = 1;

/**
 * 基线之后的结构改动。库处于哪一版记在 PRAGMA user_version 里；每条迁移只跑一次，和版本号的更新在同一个事务里，
 * 中途失败整条回滚、进程拒绝启动（不会停在半截）。
 * 加一条迁移时：version 从 BASE_SCHEMA_VERSION + 1 起递增，name 写清楚改了什么；
 * 同时把 schema.ts 改成改完之后的样子——全新的库不跑迁移，直接按 schema.ts 建成最新版。例：
 *   { version: 2, name: '应用加一列 xxx', up: () => db.exec(`ALTER TABLE apps ADD COLUMN xxx TEXT NOT NULL DEFAULT ''`) },
 */
const MIGRATIONS: { version: number; name: string; up: () => void }[] = [];

/** 程序认识的最新库版本 */
const LATEST_SCHEMA_VERSION = MIGRATIONS.length ? MIGRATIONS[MIGRATIONS.length - 1]!.version : BASE_SCHEMA_VERSION;

export function schemaVersion(): number {
  return Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
}

/**
 * 启动时调用：空库建成最新结构；已有的库跑它还没跑过的迁移。返回这次跑了哪些迁移。
 * 库比程序新（拿旧版本程序开新库）、或者有表却没有结构版本（不是这个程序建的）时抛错，不带着不认识的结构硬跑。
 */
export function migrate(): number[] {
  const cur = schemaVersion();
  if (cur > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `数据库是第 ${cur} 版，这个程序只认识到第 ${LATEST_SCHEMA_VERSION} 版：请用新版本的程序，或从升级前的备份恢复数据库`,
    );
  }
  const empty = !db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1`)
    .get();
  if (empty) {
    // schema.ts 始终是最新结构，所以全新的库直接记成最新版，不跑任何迁移
    transaction(() => {
      applyBaseSchema();
      db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION}`);
    });
    return [];
  }
  if (cur < BASE_SCHEMA_VERSION) {
    throw new Error(
      '数据库里已经有表，但没有结构版本记录，不是这个程序建的库。请换一个空的数据目录重新开始（把旧的数据目录挪走或删掉）',
    );
  }
  const ran: number[] = [];
  for (const m of MIGRATIONS) {
    if (m.version <= cur) continue;
    try {
      transaction(() => {
        m.up();
        db.exec(`PRAGMA user_version = ${m.version}`);
      });
    } catch (e) {
      throw new Error(`数据库迁移到第 ${m.version} 版（${m.name}）失败，已回滚：${(e as Error).message}`, { cause: e });
    }
    ran.push(m.version);
    console.log(`[迁移] 数据库升到第 ${m.version} 版：${m.name}`);
  }
  return ran;
}

export function seedCardTypes(appId: string): void {
  const ins = db.prepare(
    'INSERT INTO card_types (app_id, name, duration_seconds, price, agent_allowed, enabled, sort, created_at) VALUES (?,?,?,?,1,1,?,?)',
  );
  BUILTIN_CARD_TYPES.forEach((t, i) => ins.run(appId, t.name, t.seconds, t.price, i, Date.now()));
}
