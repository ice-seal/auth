/** 代理端公告、公告、用户留言的发送 / 回复 / 删除（admin 及以上） */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { run, one, getApp, addLog, type AnnouncementRow, type AgentNoticeRow } from '../../../db.js';
import {
  getMessage,
  replyMessage,
  setMessageStatus,
  sendAdminMessage,
  MAX_REPLY,
  MAX_CONTENT,
} from '../../../services/messages.js';
import { ok, fail, parseOr400, opOf, messageView, handle, agentNoticeSchema, announcementSchema } from '../shared.js';
import { idParam } from '../../request.js';

export async function noticesWriteRoutes(priv: FastifyInstance): Promise<void> {
  // 代理端公告 CRUD
  const noticeRow = (id: number) => {
    const r = one<AgentNoticeRow>('SELECT * FROM agent_notices WHERE id = ?', id);
    return r ? { ...r, enabled: !!r.enabled } : undefined;
  };
  priv.post('/admin/api/agent-notices', async (req, reply) => {
    const p = parseOr400(reply, agentNoticeSchema, req.body);
    if (!p) return;
    const r = run(
      'INSERT INTO agent_notices (title, content, type, enabled, sort, start_at, end_at, created_at) VALUES (?,?,?,?,?,?,?,?)',
      p.title,
      p.content,
      p.type,
      p.enabled ? 1 : 0,
      p.sort,
      p.start_at,
      p.end_at,
      Date.now(),
    );
    addLog('admin_agent_notice_create', { ip: req.ip, operator: opOf(req), detail: { title: p.title } });
    return ok(noticeRow(Number(r.lastInsertRowid)));
  });
  priv.put('/admin/api/agent-notices/:id', async (req, reply) => {
    const id = idParam(req);
    if (!noticeRow(id)) return fail(reply, 404, '公告不存在');
    const p = parseOr400(reply, agentNoticeSchema, req.body);
    if (!p) return;
    run(
      'UPDATE agent_notices SET title=?, content=?, type=?, enabled=?, sort=?, start_at=?, end_at=? WHERE id=?',
      p.title,
      p.content,
      p.type,
      p.enabled ? 1 : 0,
      p.sort,
      p.start_at,
      p.end_at,
      id,
    );
    addLog('admin_agent_notice_update', { ip: req.ip, operator: opOf(req), detail: { id, title: p.title } });
    return ok(noticeRow(id));
  });
  priv.delete('/admin/api/agent-notices/:id', async (req, reply) => {
    const id = idParam(req);
    if (!noticeRow(id)) return fail(reply, 404, '公告不存在');
    run('DELETE FROM agent_notices WHERE id = ?', id);
    addLog('admin_agent_notice_delete', { ip: req.ip, operator: opOf(req), detail: { id } });
    return ok();
  });

  // 后台主动给某张卡的用户发消息
  priv.post('/admin/api/messages/send', async (req, reply) => {
    const p = parseOr400(
      reply,
      z.object({
        app_id: z.string().min(1),
        card_key: z.string().min(1).max(128),
        content: z.string().min(1, '内容不能为空').max(MAX_CONTENT),
      }),
      req.body,
    );
    if (!p) return;
    if (!getApp(p.app_id)) return fail(reply, 404, '应用不存在');
    return handle(reply, () => ok(messageView(sendAdminMessage(p.app_id, p.card_key, p.content, opOf(req), req.ip))));
  });

  // 用户留言：回复 / 改状态 / 删除
  priv.post('/admin/api/messages/:id/reply', async (req, reply) => {
    const m = getMessage(idParam(req));
    if (!m) return fail(reply, 404, '留言不存在');
    const p = parseOr400(reply, z.object({ reply: z.string().min(1, '回复内容不能为空').max(MAX_REPLY) }), req.body);
    if (!p) return;
    return handle(reply, () => ok(messageView(replyMessage(m, p.reply, opOf(req), req.ip)))); // 只有空白的回复按 400 回，不是 500
  });

  priv.post('/admin/api/messages/:id/status', async (req, reply) => {
    const m = getMessage(idParam(req));
    if (!m) return fail(reply, 404, '留言不存在');
    const p = parseOr400(reply, z.object({ status: z.enum(['pending', 'replied', 'closed']) }), req.body);
    if (!p) return;
    return ok(messageView(setMessageStatus(m, p.status, opOf(req), req.ip)));
  });

  priv.delete('/admin/api/messages/:id', async (req, reply) => {
    const m = getMessage(idParam(req));
    if (!m) return fail(reply, 404, '留言不存在');
    run('DELETE FROM messages WHERE id = ?', m.id);
    addLog('admin_message_delete', {
      appId: m.app_id,
      cardKey: m.card_key,
      ip: req.ip,
      operator: opOf(req),
      detail: { id: m.id },
    });
    return ok();
  });

  // 公告
  priv.post('/admin/api/announcements', async (req, reply) => {
    const p = parseOr400(reply, announcementSchema, req.body);
    if (!p) return;
    if (!getApp(p.app_id)) return fail(reply, 404, '应用不存在');
    const r = run(
      'INSERT INTO announcements (app_id, title, content, type, enabled, sort, start_at, end_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      p.app_id,
      p.title,
      p.content,
      p.type,
      p.enabled ? 1 : 0,
      p.sort,
      p.start_at,
      p.end_at,
      Date.now(),
    );
    addLog('admin_announcement_create', {
      appId: p.app_id,
      ip: req.ip,
      operator: opOf(req),
      detail: { title: p.title },
    });
    return ok(one<AnnouncementRow>('SELECT * FROM announcements WHERE id = ?', Number(r.lastInsertRowid)));
  });

  priv.put('/admin/api/announcements/:id', async (req, reply) => {
    const id = idParam(req);
    const row = one<AnnouncementRow>('SELECT * FROM announcements WHERE id = ?', id);
    if (!row) return fail(reply, 404, '公告不存在');
    const p = parseOr400(reply, announcementSchema.omit({ app_id: true }), req.body);
    if (!p) return;
    run(
      'UPDATE announcements SET title=?, content=?, type=?, enabled=?, sort=?, start_at=?, end_at=? WHERE id=?',
      p.title,
      p.content,
      p.type,
      p.enabled ? 1 : 0,
      p.sort,
      p.start_at,
      p.end_at,
      id,
    );
    addLog('admin_announcement_update', {
      appId: row.app_id,
      ip: req.ip,
      operator: opOf(req),
      detail: { id, title: p.title },
    });
    return ok(one<AnnouncementRow>('SELECT * FROM announcements WHERE id = ?', id));
  });

  priv.delete('/admin/api/announcements/:id', async (req, reply) => {
    const id = idParam(req);
    const row = one<AnnouncementRow>('SELECT * FROM announcements WHERE id = ?', id);
    if (!row) return fail(reply, 404, '公告不存在');
    run('DELETE FROM announcements WHERE id = ?', id);
    addLog('admin_announcement_delete', { appId: row.app_id, ip: req.ip, operator: opOf(req), detail: { id } });
    return ok();
  });
}
