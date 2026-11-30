/** 下发给客户端的内容：远程变量、云函数、资源文件的列表与下载（任何管理员角色） */
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { all, getApp, type VariableRow } from '../../../db.js';
import { listFunctions } from '../../../services/functions.js';
import { listResources, getResourceMetaById, getResourceFile } from '../../../services/resources.js';
import { ok, fail } from '../shared.js';
import { idParam, pathOf } from '../../request.js';

export async function contentReadRoutes(priv: FastifyInstance): Promise<void> {
  priv.get('/admin/api/apps/:appId/vars', async (req, reply) => {
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    return ok(
      all<VariableRow>('SELECT * FROM variables WHERE app_id = ? ORDER BY key', appId).map((r) => ({
        ...r,
        trial_visible: !!r.trial_visible,
      })),
    );
  });

  // 云函数
  priv.get('/admin/api/apps/:appId/functions', async (req, reply) => {
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    return ok(listFunctions(appId).map((f) => ({ ...f, enabled: !!f.enabled })));
  });

  // 资源文件：列表 / 下载
  priv.get('/admin/api/apps/:appId/resources', async (req, reply) => {
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    return ok(listResources(appId).map((r) => ({ ...r, enabled: !!r.enabled })));
  });

  priv.get('/admin/api/apps/:appId/resources/:id/download', async (req, reply) => {
    const { appId } = pathOf(req);
    const id = idParam(req);
    const meta = getResourceMetaById(appId, id);
    const file = meta ? getResourceFile(meta.id) : undefined;
    if (!meta || !file) return fail(reply, 404, '资源不存在');
    return reply
      .header('Content-Type', meta.content_type || 'application/octet-stream')
      .header('Content-Length', file.size)
      .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(meta.filename || meta.name)}`)
      .send(fs.createReadStream(file.path));
  });
}
