import type { Millis } from './common'

// ---------------------------------------------------------------- 管理员

export type AdminRole = 'super_admin' | 'admin' | 'viewer'

export interface AdminLoginResult {
  token: string
  username: string
  role: AdminRole
}

export interface AdminMe {
  id: number
  username: string
  role: AdminRole
}

export interface AdminUser {
  id: number
  username: string
  role: AdminRole
  created_at: Millis
  last_login_at: Millis | null
}

export interface AdminCreateInput {
  username: string
  password: string
  role: AdminRole
  /** 新建超级管理员时要带上操作者自己的登录密码 */
  current_password?: string
}

export interface AdminUpdateInput {
  role?: AdminRole
  password?: string
  /** 提成超级管理员、重设密码时要带上操作者自己的登录密码 */
  current_password?: string
}

/** 生成备用密钥 / 转正之后的两把公钥 */
export interface SignKeyState {
  sign_pub: string
  sign_pub_next: string | null
}

export interface ServerInfo {
  sign_pub: string
  /** 备用签名公钥（没有生成备用密钥时为 null） */
  sign_pub_next: string | null
  uptime_seconds: number
  node: string
  version: string
  /** 数据库结构版本（迁移到了第几版） */
  schema_version: number
  /** 安全检查结果（默认密码、验证码关闭、未信任反代头等），为空表示没有问题 */
  warnings: string[]
  /** 是否开启 IP 归属地 */
  ip_geo: boolean
}

export interface PasswordChangeInput {
  old_password: string
  new_password: string
}
