/**
 * 代理端「弹窗」公告的已弹记录（sessionStorage，键 agent_notice_<id>）。
 * 文档约定是「代理每次登录后弹一次」：登录成功和退出登录时都清掉，同一个标签页重新登录（或换一个代理登录）会再弹。
 */
export function clearAgentNoticeMarks(): void {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i)
      if (k && k.startsWith('agent_notice_')) sessionStorage.removeItem(k)
    }
  } catch {
    /* 隐私模式 */
  }
}
