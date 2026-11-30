/** 下发给客户端的内容：远程变量、资源文件的增删改（admin 及以上） */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { run, one, transaction, getApp, addLog, setVar } from '../../../db.js';
import { config } from '../../../config.js';
import { getResourceMetaById, putResource, deleteResource, RESOURCE_NAME_RE } from '../../../services/resources.js';
import { ok, fail, parseOr400, opOf, nullableTs, varSchema } from '../shared.js';
import { idParam, pathOf, queryOf } from '../../request.js';

export async function contentWriteRoutes(priv: FastifyInstance): Promise<void> {
  // 远程变量
  priv.put('/admin/api/apps/:appId/vars', async (req, reply) => {
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    const p = parseOr400(reply, varSchema, req.body);
    if (!p) return;
    setVar(appId, p);
    run('UPDATE apps SET vars_version = vars_version + 1 WHERE app_id = ?', appId);
    addLog('admin_var_set', {
      appId,
      ip: req.ip,
      operator: opOf(req),
      detail: { key: p.key, start_at: p.start_at ?? undefined, trial_visible: p.trial_visible },
    });
    return ok();
  });

  // 批量导入远程变量（粘贴），同名覆盖；可统一指定生效时间
  priv.post('/admin/api/apps/:appId/vars/import', { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    // 500 条 × 20000 字
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    const p = parseOr400(
      reply,
      z.object({ items: z.array(varSchema).min(1).max(500), start_at: nullableTs }),
      req.body,
    );
    if (!p) return;
    transaction(() => {
      for (const v of p.items) setVar(appId, { ...v, start_at: v.start_at ?? p.start_at });
      run('UPDATE apps SET vars_version = vars_version + 1 WHERE app_id = ?', appId);
    });
    addLog('admin_vars_import', {
      appId,
      ip: req.ip,
      operator: opOf(req),
      detail: { count: p.items.length, start_at: p.start_at ?? undefined },
    });
    return ok({ imported: p.items.length });
  });

  priv.delete('/admin/api/apps/:appId/vars/:key', async (req, reply) => {
    const { appId, key } = pathOf(req);
    const r = run('DELETE FROM variables WHERE app_id = ? AND key = ?', appId, key);
    if (Number(r.changes) === 0) return fail(reply, 404, '变量不存在');
    run('UPDATE apps SET vars_version = vars_version + 1 WHERE app_id = ?', appId);
    addLog('admin_var_delete', { appId, ip: req.ip, operator: opOf(req), detail: { key } });
    return ok();
  });

  // 资源文件：上传 / 替换（原始字节 PUT，文件名与说明放在 query）、改元数据、删除
  // octet-stream 解析器只注册在这个子插件里，别的接口收到 octet-stream 直接 415，不会先把 20 MB 读进内存
  priv.register(async (bin) => {
    bin.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: config.resourceMaxMb * 1024 * 1024 },
      (_req, body, done) => done(null, body),
    );
    bin.put(
      '/admin/api/apps/:appId/resources/:name',
      { bodyLimit: config.resourceMaxMb * 1024 * 1024 },
      async (req, reply) => {
        const { appId, name } = pathOf(req);
        if (!getApp(appId)) return fail(reply, 404, '应用不存在');
        if (!RESOURCE_NAME_RE.test(name))
          return fail(reply, 400, '资源名为字母 / 数字 / 下划线开头，可含 . -，最长 64');
        if (!Buffer.isBuffer(req.body)) return fail(reply, 400, '请以 application/octet-stream 上传文件内容');
        const content = req.body as Buffer;
        if (content.length === 0) return fail(reply, 400, '文件为空');
        const q = queryOf(req);
        const filename = (q.filename ?? '').trim().slice(0, 200) || undefined; // 替换时不传则保留原文件名
        const ctype = (q.content_type ?? '').trim().slice(0, 100) || undefined;
        const remark = q.remark === undefined ? undefined : q.remark.slice(0, 200);
        const meta = putResource(appId, name, filename, ctype, content, remark);
        addLog('admin_resource_put', {
          appId,
          ip: req.ip,
          operator: opOf(req),
          detail: { name, size: content.length, md5: meta.md5 },
        });
        return ok({ ...meta, enabled: !!meta.enabled });
      },
    );
  });

  priv.post('/admin/api/apps/:appId/resources/:id/meta', async (req, reply) => {
    const { appId } = pathOf(req);
    const id = idParam(req);
    const meta = getResourceMetaById(appId, id);
    if (!meta) return fail(reply, 404, '资源不存在');
    const p = parseOr400(
      reply,
      z.object({
        name: z.string().regex(RESOURCE_NAME_RE, '资源名为字母 / 数字 / 下划线开头，可含 . -，最长 64').optional(),
        enabled: z.boolean().optional(),
        remark: z.string().max(200).optional(),
      }),
      req.body,
    );
    if (!p) return;
    if (
      p.name &&
      p.name !== meta.name &&
      one('SELECT 1 AS x FROM resources WHERE app_id = ? AND name = ?', appId, p.name)
    )
      return fail(reply, 400, '同名资源已存在');
    run(
      'UPDATE resources SET name = ?, enabled = ?, remark = ?, updated_at = ? WHERE id = ?',
      p.name ?? meta.name,
      (p.enabled ?? !!meta.enabled) ? 1 : 0,
      p.remark ?? meta.remark,
      Date.now(),
      meta.id,
    );
    addLog('admin_resource_update', { appId, ip: req.ip, operator: opOf(req), detail: { name: p.name ?? meta.name } });
    const out = getResourceMetaById(appId, meta.id)!;
    return ok({ ...out, enabled: !!out.enabled });
  });

  priv.delete('/admin/api/apps/:appId/resources/:id', async (req, reply) => {
    const { appId } = pathOf(req);
    const id = idParam(req);
    const meta = getResourceMetaById(appId, id);
    if (!meta) return fail(reply, 404, '资源不存在');
    deleteResource(meta.id);
    addLog('admin_resource_delete', { appId, ip: req.ip, operator: opOf(req), detail: { name: meta.name } });
    return ok();
  });
}
