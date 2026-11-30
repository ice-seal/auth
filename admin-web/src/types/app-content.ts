import type { Millis } from './common'

// ---------------------------------------------------------------- 远程变量

export interface AppVar {
  key: string
  value: string
  remark: string
  /** 定时生效，null = 立即 */
  start_at?: Millis | null
  /** 是否也发给试用会话。提交时不带 = 新变量不可见、已有变量保持原设置 */
  trial_visible?: boolean
}

export interface VarsImportInput {
  items: AppVar[]
  /** 统一生效时间（条目自己没填时用） */
  start_at?: Millis | null
}

// ---------------------------------------------------------------- 资源文件

export interface AppResource {
  id: number
  app_id: string
  name: string
  filename: string
  size: number
  md5: string
  content_type: string
  enabled: boolean
  remark: string
  created_at: number
  updated_at: number
}

export interface ResourceMetaInput {
  name?: string
  enabled?: boolean
  remark?: string
}

// ---------------------------------------------------------------- 云函数

export interface CloudFunctionInput {
  name: string
  code: string
  enabled: boolean
  timeout_ms: number
  /** 每张卡（试用会话按 IP）每天最多调用次数，0 = 不限 */
  daily_limit: number
  /** 每次调用扣多少点（只对计点卡生效；计时卡不扣，试用不能调用），0 = 不扣 */
  cost: number
  remark: string
}

export interface CloudFunction extends CloudFunctionInput {
  id: number
  app_id: string
  call_count: number
  last_called_at: number | null
  last_error: string | null
  created_at: number
  updated_at: number
}

export interface FunctionTestInput {
  code: string
  timeout_ms: number
  params?: unknown
  card_key?: string
  hwid?: string
}

export type FunctionTestResult = { ok: true; result: unknown; ms: number } | { ok: false; error: string }
