import { ElMessageBox } from 'element-plus'

/** 确认框；用户取消返回 false */
export async function confirmAction(
  message: string,
  opts: { danger?: boolean; title?: string } = {},
): Promise<boolean> {
  try {
    await ElMessageBox.confirm(message, opts.title ?? '确认操作', {
      type: opts.danger ? 'error' : 'warning',
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      confirmButtonClass: opts.danger ? 'el-button--danger' : '',
    })
    return true
  } catch {
    return false
  }
}

/**
 * 再输一次自己的登录密码：新建超级管理员、把别人提成超级管理员、给管理员重设密码时服务端要求带上。
 * 用户取消返回 null
 */
export async function promptOwnPassword(what: string): Promise<string | null> {
  try {
    const { value } = await ElMessageBox.prompt(`${what}需要再确认一次身份。请输入你自己的登录密码：`, '确认身份', {
      inputType: 'password',
      inputPlaceholder: '当前账号的登录密码',
      inputValidator: (v) => !!v || '请输入密码',
      confirmButtonText: '确定',
      cancelButtonText: '取消',
    })
    return value
  } catch {
    return null
  }
}

/** 输入新密码；用户取消返回 null */
export async function promptNewPassword(target: string): Promise<string | null> {
  try {
    const { value } = await ElMessageBox.prompt(`为「${target}」设置新密码（至少 6 位）`, '重置密码', {
      inputType: 'password',
      inputPattern: /^.{6,64}$/,
      inputErrorMessage: '密码长度 6-64 位',
      confirmButtonText: '确定',
      cancelButtonText: '取消',
    })
    return value
  } catch {
    return null
  }
}
