/** 应用：新建、修改、程序指纹、版本恢复、复制、冻结、清理绑定、删除，以及删除试用记录（admin 及以上） */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { LIMITS } from '../../../limits.js';
import { INTEGRITY_MODES, addFingerprint, deleteFingerprint } from '../../../services/protect.js';
import { run, transaction, getApp, addLog } from '../../../db.js';
import { freezeApp, unfreezeApp, resetTrial, unbindAllDevices } from '../../../services/cards.js';
import { recordVersion, restoreVersion, cloneApp } from '../../../services/apps.js';
import { kickApp } from '../../../session.js';
import { E } from '../../../errors.js';
import { ok, fail, parseOr400, opOf, handle, appSchema, insertApp } from '../shared.js';
import { idParam, pathOf } from '../../request.js';

export async function appsWriteRoutes(priv: FastifyInstance): Promise<void> {
  // 应用
  priv.post('/admin/api/apps', async (req, reply) => {
    const p = parseOr400(reply, appSchema, req.body);
    if (!p) return;
    if (getApp(p.app_id)) return fail(reply, 400, 'app_id 已存在');
    insertApp(p);
    addLog('admin_app_create', { appId: p.app_id, ip: req.ip, operator: opOf(req) });
    return ok(getApp(p.app_id));
  });

  priv.put('/admin/api/apps/:appId', async (req, reply) => {
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    const p = parseOr400(reply, appSchema.omit({ app_id: true }), req.body);
    if (!p) return;
    const before = getApp(appId)!;
    run(
      `UPDATE apps SET name=?, status=?, maintenance_msg=?, latest_version=?, min_version=?, force_update=?, update_url=?, update_notes=?, update_md5=?,
      heartbeat_interval=?, allow_multi_login=?, max_unbinds=?, unbind_deduct_hours=?, trial_enabled=?, trial_seconds=?, integrity_mode=? WHERE app_id=?`,
      p.name,
      p.status,
      p.maintenance_msg,
      p.latest_version,
      p.min_version,
      p.force_update ? 1 : 0,
      p.update_url,
      p.update_notes,
      p.update_md5,
      p.heartbeat_interval,
      p.allow_multi_login ? 1 : 0,
      p.max_unbinds,
      p.unbind_deduct_hours,
      p.trial_enabled ? 1 : 0,
      p.trial_seconds,
      p.integrity_mode ?? before.integrity_mode,
      appId,
    );
    addLog('admin_app_update', { appId, ip: req.ip, operator: opOf(req) });
    recordVersion(appId, before, p, opOf(req)); // 更新设置变了记一条版本历史
    return ok(getApp(appId));
  });

  // 程序指纹（登记 / 删除 / 校验模式）
  priv.post('/admin/api/apps/:appId/fingerprints', async (req, reply) => {
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    const p = parseOr400(
      reply,
      z.object({
        sha256: z.string().regex(/^[0-9a-fA-F]{64}$/, '指纹应为 64 位十六进制的 SHA-256'),
        version: z.string().max(32).default(''),
        remark: z.string().max(LIMITS.remarkMax).default(''),
      }),
      req.body,
    );
    if (!p) return;
    return handle(reply, () => {
      const row = addFingerprint(appId, p.sha256, p.version, p.remark);
      addLog('admin_fingerprint_add', {
        appId,
        ip: req.ip,
        operator: opOf(req),
        detail: { sha256: row.sha256, version: row.version },
      });
      return ok(row);
    });
  });
  priv.delete('/admin/api/apps/:appId/fingerprints/:id', async (req, reply) => {
    const { appId } = pathOf(req);
    const id = idParam(req);
    if (!deleteFingerprint(appId, id)) return fail(reply, 404, '指纹不存在');
    addLog('admin_fingerprint_delete', { appId, ip: req.ip, operator: opOf(req), detail: { id: id } });
    return ok();
  });
  priv.put('/admin/api/apps/:appId/integrity-mode', async (req, reply) => {
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    const p = parseOr400(reply, z.object({ mode: z.enum(INTEGRITY_MODES) }), req.body);
    if (!p) return;
    run('UPDATE apps SET integrity_mode = ? WHERE app_id = ?', p.mode, appId);
    addLog('admin_integrity_mode', { appId, ip: req.ip, operator: opOf(req), detail: { mode: p.mode } });
    return ok(getApp(appId));
  });
  // 版本历史恢复 / 删除；复制应用
  priv.post('/admin/api/apps/:appId/versions/:id/restore', async (req, reply) => {
    const { appId } = pathOf(req);
    const id = idParam(req);
    const app = getApp(appId);
    if (!app) return fail(reply, 404, '应用不存在');
    return handle(reply, () => ok(transaction(() => restoreVersion(app, id, opOf(req), req.ip))));
  });
  priv.delete('/admin/api/apps/:appId/versions/:id', async (req, reply) => {
    const { appId } = pathOf(req);
    const id = idParam(req);
    const r = run('DELETE FROM app_versions WHERE id = ? AND app_id = ?', id, appId);
    if (Number(r.changes) === 0) return fail(reply, 404, '版本记录不存在');
    addLog('admin_app_version_delete', { appId, ip: req.ip, operator: opOf(req), detail: { id: id } });
    return ok();
  });
  priv.post('/admin/api/apps/:appId/clone', async (req, reply) => {
    const sourceId = pathOf(req).appId;
    const p = parseOr400(
      reply,
      z.object({
        app_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'app_id 只能是字母、数字、下划线、横线'),
        name: z.string().min(1).max(100),
        copy_agent_perms: z.boolean().default(false),
      }),
      req.body,
    );
    if (!p) return;
    if (!getApp(sourceId)) return fail(reply, 404, '源应用不存在');
    return handle(reply, () =>
      ok(
        transaction(() =>
          cloneApp({
            sourceId,
            newId: p.app_id,
            name: p.name,
            copyAgentPerms: p.copy_agent_perms,
            operator: opOf(req),
            ip: req.ip,
          }),
        ),
      ),
    );
  });

  priv.post('/admin/api/apps/:appId/freeze', async (req, reply) => {
    const appId = pathOf(req).appId;
    const app = getApp(appId);
    if (!app) return fail(reply, 404, '应用不存在');
    const p = parseOr400(reply, z.object({ note: z.string().max(200).default('') }), req.body ?? {});
    if (!p) return;
    return handle(reply, () => ok(transaction(() => freezeApp(app, opOf(req), p.note, req.ip))));
  });

  priv.post('/admin/api/apps/:appId/unfreeze', async (req, reply) => {
    const appId = pathOf(req).appId;
    const app = getApp(appId);
    if (!app) return fail(reply, 404, '应用不存在');
    return handle(reply, () => ok(transaction(() => unfreezeApp(app, opOf(req), req.ip))));
  });

  // 整应用清理绑定
  priv.post('/admin/api/apps/:appId/unbind-all', async (req, reply) => {
    const app = getApp(pathOf(req).appId);
    if (!app) return fail(reply, 404, '应用不存在');
    return handle(reply, () => ok(transaction(() => unbindAllDevices(app, opOf(req), req.ip))));
  });

  priv.delete('/admin/api/trials/:id', async (req, reply) => {
    const id = idParam(req);
    if (!Number.isFinite(id)) return fail(reply, 400, '参数错误');
    return handle(reply, () => ok(transaction(() => resetTrial(id, opOf(req), req.ip))));
  });

  priv.delete('/admin/api/apps/:appId', async (req, reply) => {
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    kickApp(appId, E.APP_DISABLED); // 在线会话立即失效，不再占用在线统计
    run('DELETE FROM apps WHERE app_id = ?', appId);
    addLog('admin_app_delete', { appId, ip: req.ip, operator: opOf(req) });
    return ok();
  });
}
