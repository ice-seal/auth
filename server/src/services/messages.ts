/**
 * 用户留言：
 * 客户端登录后发留言（联系方式 + 内容），能看到自己留言的状态与管理员回复；管理员在后台按应用查看、回复、关闭、删除。
 */
import { one, all, run, count, addLog, getCard, type MessageRow, type Operator } from '../db.js';
import { ApiError, E } from '../errors.js';

import { LIMITS } from '../limits.js';

export const MAX_CONTENT = LIMITS.message.contentMax;
export const MAX_CONTACT = LIMITS.message.contactMax;
export const MAX_REPLY = LIMITS.message.replyMax;
/** 每张卡（试用按机器码）每天最多留言条数 */
const MAX_PER_DAY = 20;

export type MessageStatus = 'pending' | 'replied' | 'closed';

export interface FeedbackInput {
  appId: string;
  cardKey: string | null;
  hwid: string;
  ip: string;
  contact: string;
  content: string;
}

export function createFeedback(input: FeedbackInput) {
  const content = input.content.trim();
  if (!content) throw new ApiError(E.BAD_REQUEST, '留言内容不能为空');
  const now = Date.now();
  const since = now - 86400_000;
  const n = input.cardKey
    ? count(
        'SELECT COUNT(*) AS c FROM messages WHERE app_id = ? AND card_key = ? AND from_admin = 0 AND created_at > ?',
        input.appId,
        input.cardKey,
        since,
      )
    : count(
        'SELECT COUNT(*) AS c FROM messages WHERE app_id = ? AND card_key IS NULL AND hwid = ? AND from_admin = 0 AND created_at > ?',
        input.appId,
        input.hwid,
        since,
      );
  if (n >= MAX_PER_DAY) throw new ApiError(E.RATE_LIMIT, `留言太频繁，每天最多 ${MAX_PER_DAY} 条`);
  const r = run(
    'INSERT INTO messages (app_id, card_key, hwid, ip, contact, content, status, created_at) VALUES (?,?,?,?,?,?,?,?)',
    input.appId,
    input.cardKey,
    input.hwid,
    input.ip,
    input.contact.trim().slice(0, MAX_CONTACT),
    content.slice(0, MAX_CONTENT),
    'pending',
    now,
  );
  addLog('feedback', {
    appId: input.appId,
    cardKey: input.cardKey,
    ip: input.ip,
    detail: {
      id: Number(r.lastInsertRowid),
      contact: input.contact.trim().slice(0, MAX_CONTACT) || undefined,
      trial: input.cardKey ? undefined : true,
    },
  });
  return { id: Number(r.lastInsertRowid), created_at: now };
}

/** 客户端看到的字段（不含 IP / 机器码） */
function clientView(m: MessageRow) {
  return {
    id: m.id,
    contact: m.contact,
    content: m.content,
    status: m.status,
    reply: m.reply,
    replied_at: m.replied_at,
    created_at: m.created_at,
    from_admin: !!m.from_admin,
  };
}

/** 后台主动发消息给某张卡的用户。客户端在 feedbacks 里看到 from_admin = true 的一条 */
export function sendAdminMessage(
  appId: string,
  cardKey: string,
  content: string,
  operator: Operator,
  ip: string,
): MessageRow {
  const text = content.trim().slice(0, MAX_CONTENT);
  if (!text) throw new ApiError(E.BAD_REQUEST, '内容不能为空');
  const card = getCard(cardKey.trim().toUpperCase());
  if (!card || card.app_id !== appId) throw new ApiError(E.BAD_REQUEST, '该应用下没有这张卡');
  const now = Date.now();
  const r = run(
    'INSERT INTO messages (app_id, card_key, hwid, ip, contact, content, status, reply, replied_at, replied_by, from_admin, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,1,?)',
    appId,
    card.card_key,
    '',
    '',
    '',
    text,
    'replied',
    null,
    now,
    operator.name ?? 'admin',
    now,
  );
  addLog('admin_message_send', {
    appId,
    cardKey: card.card_key,
    ip,
    operator,
    detail: { id: Number(r.lastInsertRowid) },
  });
  return getMessage(Number(r.lastInsertRowid))!;
}

/** 本卡（或本机器试用）的留言，最新在前，最多 50 条 */
export function listOwnFeedback(appId: string, cardKey: string | null, hwid: string) {
  const rows = cardKey
    ? all<MessageRow>(
        'SELECT * FROM messages WHERE app_id = ? AND card_key = ? ORDER BY id DESC LIMIT 50',
        appId,
        cardKey,
      )
    : all<MessageRow>(
        'SELECT * FROM messages WHERE app_id = ? AND card_key IS NULL AND hwid = ? ORDER BY id DESC LIMIT 50',
        appId,
        hwid,
      );
  return rows.map(clientView);
}

export function getMessage(id: number): MessageRow | undefined {
  return one<MessageRow>('SELECT * FROM messages WHERE id = ?', id);
}

export function replyMessage(m: MessageRow, reply: string, operator: Operator, ip: string): MessageRow {
  const text = reply.trim().slice(0, MAX_REPLY);
  if (!text) throw new ApiError(E.BAD_REQUEST, '回复内容不能为空');
  run(
    'UPDATE messages SET reply = ?, replied_at = ?, replied_by = ?, status = ? WHERE id = ?',
    text,
    Date.now(),
    operator.name ?? 'admin',
    'replied',
    m.id,
  );
  addLog('admin_message_reply', { appId: m.app_id, cardKey: m.card_key, ip, operator, detail: { id: m.id } });
  return getMessage(m.id)!;
}

export function setMessageStatus(m: MessageRow, status: MessageStatus, operator: Operator, ip: string): MessageRow {
  run('UPDATE messages SET status = ? WHERE id = ?', status, m.id);
  addLog('admin_message_status', { appId: m.app_id, cardKey: m.card_key, ip, operator, detail: { id: m.id, status } });
  return getMessage(m.id)!;
}

export function pendingCount(appId?: string): number {
  return appId
    ? count("SELECT COUNT(*) AS c FROM messages WHERE app_id = ? AND status = 'pending'", appId)
    : count("SELECT COUNT(*) AS c FROM messages WHERE status = 'pending'");
}
