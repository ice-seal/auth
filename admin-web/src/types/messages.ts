import type { Millis, PageQuery } from './common'

// ---------------------------------------------------------------- 用户留言

export type MessageStatus = 'pending' | 'replied' | 'closed'

export interface UserMessage {
  id: number
  app_id: string
  /** 后台主动发送的消息（content 是管理员写的话） */
  from_admin: boolean
  card_key: string | null
  hwid: string
  ip: string
  contact: string
  content: string
  status: MessageStatus
  reply: string | null
  replied_at: number | null
  replied_by: string | null
  created_at: number
}

export interface SendMessageInput {
  app_id: string
  card_key: string
  content: string
}

export interface MessageQuery extends PageQuery {
  app_id?: string
  status?: MessageStatus | ''
  q?: string
}

export interface AgentNoticeInput {
  title: string
  content: string
  type: AnnouncementType
  enabled: boolean
  sort: number
  start_at?: Millis | null
  end_at?: Millis | null
}

export interface AgentNotice extends Omit<AgentNoticeInput, 'start_at' | 'end_at'> {
  id: number
  start_at: Millis | null
  end_at: Millis | null
  created_at: Millis
}

/** 代理端看到的公告 */
export interface AgentNoticeView {
  id: number
  title: string
  content: string
  type: AnnouncementType
  created_at: Millis
}

// ---------------------------------------------------------------- 公告

export type AnnouncementType = 'info' | 'warning' | 'popup'

export interface Announcement {
  id: number
  app_id: string
  title: string
  content: string
  type: AnnouncementType
  enabled: boolean
  sort: number
  start_at: Millis | null
  end_at: Millis | null
  created_at?: Millis
}

export interface AnnouncementInput {
  app_id: string
  title: string
  content: string
  type: AnnouncementType
  enabled: boolean
  sort: number
  start_at?: Millis | null
  end_at?: Millis | null
}
