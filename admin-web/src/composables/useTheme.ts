import { ref, watch } from 'vue'

export type ThemeMode = 'light' | 'dark'

const KEY = 'authsys_theme'

function readStored(): ThemeMode | null {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'dark' ? v : null
  } catch {
    return null
  }
}

function systemPrefers(): ThemeMode {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

const mode = ref<ThemeMode>(readStored() ?? systemPrefers())

function apply(m: ThemeMode): void {
  document.documentElement.classList.toggle('dark', m === 'dark')
}

apply(mode.value)
watch(mode, (m) => {
  apply(m)
  try {
    localStorage.setItem(KEY, m)
  } catch {
    /* 隐私模式 */
  }
})

/** 浅色 / 深色模式（html.dark + Element Plus dark css-vars），记在 localStorage，无记录时跟随系统 */
export function useTheme() {
  const toggle = (): void => {
    mode.value = mode.value === 'dark' ? 'light' : 'dark'
  }
  const set = (m: ThemeMode): void => {
    mode.value = m
  }
  return { mode, toggle, set }
}
