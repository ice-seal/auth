import { createHttp } from './http'
import type { App } from '@/types'

/** 安装向导接口（服务端 routes/install.ts）。不需要登录，凭安装码 */
const http = createHttp({
  baseURL: '/install/api',
  getToken: () => '',
  onUnauthorized: () => {},
})

export type CaptchaMode = 'off' | 'auto' | 'always'
export type SettingKey =
  'TRUST_PROXY' | 'LOGIN_CAPTCHA' | 'BACKUP_PASSPHRASE' | 'IP_GEO' | 'LOG_RETENTION_DAYS' | 'LOG_RETENTION_OP_DAYS'

export interface InstallStatus {
  installed: boolean
  version: string
}

export interface InstallEnv {
  version: string
  node: string
  platform: string
  data_dir: string
  listen: string
  supervisor: string
  local_addresses: string[]
  via_proxy: boolean
  remote_address: string
  suggested_trust_proxy: string
  locked: SettingKey[]
  current: {
    trust_proxy: string
    login_captcha: CaptchaMode
    ip_geo: string
    log_retention_days: number
    log_retention_op_days: number
    backup_passphrase_set: boolean
  }
}

export interface InstallInput {
  code: string
  admin: { username: string; password: string }
  settings: {
    trust_proxy: string
    login_captcha: CaptchaMode
    backup_passphrase: string
    ip_geo: 'off' | 'ip-api'
    log_retention_days: number
    log_retention_op_days: number
  }
  app?: { app_id: string; name: string }
}

export interface InstallResult {
  sign_pub: string
  sign_pub_next: string | null
  app: App | null
  restarting: boolean
  restart_required: boolean
  locked: SettingKey[]
}

export const getInstallStatus = () => http.get<InstallStatus>('/status', undefined, { silent: true })
export const checkInstall = (code: string) => http.post<InstallEnv>('/check', { code }, { silent: true })
export const finishInstall = (input: InstallInput) => http.post<InstallResult>('/finish', input)
