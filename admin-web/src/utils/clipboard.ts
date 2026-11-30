import { ElMessage } from 'element-plus'

/** 复制文本到剪贴板（非 https 环境回退到 execCommand） */
export async function copyText(text: string, okMsg = '已复制'): Promise<void> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
    } else {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      ta.remove()
      if (!ok) throw new Error('copy failed')
    }
    ElMessage.success(okMsg)
  } catch {
    ElMessage.error('复制失败，请手动选择复制')
  }
}
