/**
 * 应用相关：版本更新历史、复制应用（含代理权限）。
 */
import {
  db,
  run,
  one,
  all,
  addLog,
  getApp,
  type AppRow,
  type AppVersionRow,
  type CardTypeRow,
  type Operator,
} from '../db.js';
import { ApiError, E } from '../errors.js';

export interface VersionFields {
  latest_version: string;
  min_version: string;
  force_update: boolean;
  update_url: string;
  update_notes: string;
  update_md5: string;
}

/** 应用的更新设置变了就记一条历史（同一组值不重复记） */
export function recordVersion(
  appId: string,
  before: AppRow,
  after: VersionFields,
  operator: Operator,
): AppVersionRow | undefined {
  const changed =
    before.latest_version !== after.latest_version ||
    before.min_version !== after.min_version ||
    !!before.force_update !== after.force_update ||
    before.update_url !== after.update_url ||
    before.update_notes !== after.update_notes ||
    before.update_md5 !== after.update_md5;
  if (!changed) return undefined;
  const last = one<AppVersionRow>('SELECT * FROM app_versions WHERE app_id = ? ORDER BY id DESC LIMIT 1', appId);
  if (
    last &&
    last.version === after.latest_version &&
    last.min_version === after.min_version &&
    !!last.force_update === after.force_update &&
    last.update_url === after.update_url &&
    last.update_notes === after.update_notes &&
    last.update_md5 === after.update_md5
  )
    return last;
  const r = run(
    'INSERT INTO app_versions (app_id, version, min_version, force_update, update_url, update_notes, update_md5, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?)',
    appId,
    after.latest_version,
    after.min_version,
    after.force_update ? 1 : 0,
    after.update_url,
    after.update_notes,
    after.update_md5,
    Date.now(),
    operator.name ?? 'admin',
  );
  return one<AppVersionRow>('SELECT * FROM app_versions WHERE id = ?', Number(r.lastInsertRowid));
}

export function listVersions(appId: string): AppVersionRow[] {
  return all<AppVersionRow>('SELECT * FROM app_versions WHERE app_id = ? ORDER BY id DESC', appId);
}

/** 把某条历史恢复为应用当前的更新设置 */
export function restoreVersion(app: AppRow, versionId: number, operator: Operator, ip: string): AppRow {
  const v = one<AppVersionRow>('SELECT * FROM app_versions WHERE id = ? AND app_id = ?', versionId, app.app_id);
  if (!v) throw new ApiError(E.BAD_REQUEST, '版本记录不存在');
  run(
    'UPDATE apps SET latest_version=?, min_version=?, force_update=?, update_url=?, update_notes=?, update_md5=? WHERE app_id=?',
    v.version,
    v.min_version,
    v.force_update,
    v.update_url,
    v.update_notes,
    v.update_md5,
    app.app_id,
  );
  recordVersion(
    app.app_id,
    app,
    {
      latest_version: v.version,
      min_version: v.min_version,
      force_update: !!v.force_update,
      update_url: v.update_url,
      update_notes: v.update_notes,
      update_md5: v.update_md5,
    },
    operator,
  );
  addLog('admin_app_version_restore', { appId: app.app_id, ip, operator, detail: { version: v.version, id: v.id } });
  return getApp(app.app_id)!;
}

export interface CloneInput {
  sourceId: string;
  newId: string;
  name: string;
  copyAgentPerms: boolean;
  operator: Operator;
  ip: string;
}

/** 复制应用：设置 + 卡种 + 远程变量 + 云函数 + 资源文件（不复制卡密、公告、试用、黑名单）；可选把代理对源应用卡种的授权与单价按卡种名复制过去 */
export function cloneApp(input: CloneInput): {
  app: AppRow;
  card_types: number;
  vars: number;
  functions: number;
  resources: number;
  agent_perms: number;
} {
  const src = getApp(input.sourceId);
  if (!src) throw new ApiError(E.BAD_REQUEST, '源应用不存在');
  if (getApp(input.newId)) throw new ApiError(E.BAD_REQUEST, 'app_id 已存在');
  const now = Date.now();
  run(
    `INSERT INTO apps (app_id, name, status, maintenance_msg, latest_version, min_version, force_update, update_url, update_notes, update_md5,
        heartbeat_interval, allow_multi_login, max_unbinds, unbind_deduct_hours, trial_enabled, trial_seconds, integrity_mode, created_at)
       SELECT ?, ?, status, maintenance_msg, latest_version, min_version, force_update, update_url, update_notes, update_md5,
        heartbeat_interval, allow_multi_login, max_unbinds, unbind_deduct_hours, trial_enabled, trial_seconds, integrity_mode, ? FROM apps WHERE app_id = ?`,
    input.newId,
    input.name,
    now,
    input.sourceId,
  );
  const types = all<CardTypeRow>('SELECT * FROM card_types WHERE app_id = ? ORDER BY id', input.sourceId);
  const idMap = new Map<number, number>();
  const insCt = db.prepare(
    'INSERT INTO card_types (app_id, name, duration_seconds, price, agent_allowed, enabled, sort, max_devices, prefix, free_unbinds, free_unbind_period_days, points, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  );
  for (const t of types) {
    const r = insCt.run(
      input.newId,
      t.name,
      t.duration_seconds,
      t.price,
      t.agent_allowed,
      t.enabled,
      t.sort,
      t.max_devices,
      t.prefix,
      t.free_unbinds,
      t.free_unbind_period_days,
      t.points,
      now,
    );
    idMap.set(t.id, Number(r.lastInsertRowid));
  }
  const vars = run(
    'INSERT INTO variables (app_id, key, value, remark, start_at, trial_visible) SELECT ?, key, value, remark, start_at, trial_visible FROM variables WHERE app_id = ?',
    input.newId,
    input.sourceId,
  );
  const fns = run(
    'INSERT INTO cloud_functions (app_id, name, code, enabled, timeout_ms, daily_limit, cost, remark, created_at, updated_at) SELECT ?, name, code, enabled, timeout_ms, daily_limit, cost, remark, ?, ? FROM cloud_functions WHERE app_id = ?',
    input.newId,
    now,
    now,
    input.sourceId,
  );
  const res = run(
    'INSERT INTO resources (app_id, name, filename, size, md5, content_type, blob_sha256, enabled, remark, created_at, updated_at) SELECT ?, name, filename, size, md5, content_type, blob_sha256, enabled, remark, ?, ? FROM resources WHERE app_id = ?',
    input.newId,
    now,
    now,
    input.sourceId,
  );
  let perms = 0;
  if (input.copyAgentPerms) {
    const rows = all<{ agent_id: number; card_type_id: number; price: number | null }>(
      'SELECT p.agent_id, p.card_type_id, p.price FROM agent_card_types p JOIN card_types t ON t.id = p.card_type_id WHERE t.app_id = ?',
      input.sourceId,
    );
    const insP = db.prepare('INSERT OR IGNORE INTO agent_card_types (agent_id, card_type_id, price) VALUES (?,?,?)');
    for (const p of rows) {
      const nid = idMap.get(p.card_type_id);
      if (nid) {
        insP.run(p.agent_id, nid, p.price);
        perms++;
      }
    }
  }
  addLog('admin_app_clone', {
    appId: input.newId,
    ip: input.ip,
    operator: input.operator,
    detail: {
      from: input.sourceId,
      card_types: types.length,
      vars: Number(vars.changes),
      functions: Number(fns.changes),
      resources: Number(res.changes),
      agent_perms: perms,
    },
  });
  return {
    app: getApp(input.newId)!,
    card_types: types.length,
    vars: Number(vars.changes),
    functions: Number(fns.changes),
    resources: Number(res.changes),
    agent_perms: perms,
  };
}
