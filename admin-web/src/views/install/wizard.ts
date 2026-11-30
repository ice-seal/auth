import { inject, provide, type InjectionKey, type Ref } from 'vue'
import type { CaptchaMode, SettingKey } from '@/api/install'

/**
 * 安装向导里跨步骤的表单状态。状态本身在 Install.vue 里（切换步骤时步骤组件会卸载，值不能放在步骤里；提交也在那里），
 * 这里只是把同一份状态交给各步骤组件：Install.vue 调 provideInstallWizard()，步骤组件调 useInstallWizard()，直接在表单里改。
 * 只读的数据（环境信息、安装结果等）不走这里，由 Install.vue 用属性传给步骤组件。
 */
export interface InstallWizard {
  /** 第 2 步：管理员账号 */
  admin: { username: string; password: string; confirm: string }
  /** 第 3 步：直连还是经过反向代理 */
  access: Ref<'direct' | 'proxy'>
  /** 第 3 步：访问与安全的各项设置 */
  settings: {
    trust_proxy: string
    login_captcha: CaptchaMode
    backup_passphrase: string
    backup_confirm: string
    ip_geo: 'off' | 'ip-api'
    log_retention_days: number
    log_retention_op_days: number
  }
  /** 这一项是否已经由环境变量 / .env 指定（向导里只展示，不能改） */
  isLocked: (k: SettingKey) => boolean
  /** 第 4 步：是否立即创建第一个应用 */
  createApp: Ref<boolean>
  /** 第 4 步：第一个应用 */
  firstApp: { name: string; app_id: string }
}

const INSTALL_WIZARD: InjectionKey<InstallWizard> = Symbol('install-wizard')

export function provideInstallWizard(wizard: InstallWizard): void {
  provide(INSTALL_WIZARD, wizard)
}

export function useInstallWizard(): InstallWizard {
  const wizard = inject(INSTALL_WIZARD)
  if (!wizard) throw new Error('useInstallWizard() 只能在安装向导（Install.vue）的步骤组件里使用')
  return wizard
}
