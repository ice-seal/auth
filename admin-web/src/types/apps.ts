import type { Millis } from './common'
import type { IntegrityMode } from './protection'

// ---------------------------------------------------------------- 应用

export type AppStatus = 'enabled' | 'disabled' | 'maintenance'

export interface App {
  app_id: string
  name: string
  status: AppStatus
  maintenance_msg: string
  latest_version: string
  min_version: string
  force_update: boolean
  update_url: string
  update_notes: string
  update_md5: string
  heartbeat_interval: number
  allow_multi_login: boolean
  max_unbinds: number
  unbind_deduct_hours: number
  /** 是否开启试用 */
  trial_enabled: boolean
  /** 试用时长（秒） */
  trial_seconds: number
  /** 程序指纹校验 */
  integrity_mode: IntegrityMode
  /** 应用冻结时间（null = 未冻结） */
  frozen_at: Millis | null
  vars_version: number
  created_at: Millis
  online: number
  /** 该应用的试用记录数（机器码数） */
  trials: number
}

/** 创建应用的请求体（冻结状态通过 freeze / unfreeze 接口单独修改） */
export type AppInput = Omit<App, 'vars_version' | 'created_at' | 'online' | 'trials' | 'frozen_at' | 'integrity_mode'>

/** 冻结应用的请求体 */
export interface AppFreezeInput {
  note?: string
}
/** 修改应用的请求体（app_id 不可修改） */
export type AppUpdateInput = Omit<AppInput, 'app_id'>

// ---------------------------------------------------------------- 版本历史 / 复制应用

export interface AppVersion {
  id: number
  app_id: string
  version: string
  min_version: string
  force_update: boolean
  update_url: string
  update_notes: string
  update_md5: string
  created_at: Millis
  created_by: string
}

export interface AppCloneInput {
  app_id: string
  name: string
  copy_agent_perms: boolean
}

export interface AppCloneResult {
  app: App
  card_types: number
  vars: number
  functions: number
  resources: number
  agent_perms: number
}
