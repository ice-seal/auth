import { watch, type Directive, type WatchStopHandle } from 'vue'
import { useAuthStore } from '@/stores/auth'
import type { AdminRole } from '@/types'

/** 管理端可写角色（viewer 为只读） */
export const WRITE_ROLES: readonly AdminRole[] = ['super_admin', 'admin']
/** 只有超级管理员能做的事（云函数代码以服务端权限执行，等同改服务端代码） */
export const SUPER_ROLES: readonly AdminRole[] = ['super_admin']

/**
 * v-role="['super_admin','admin']"
 * 当前管理员角色不在列表内时隐藏该元素（display: none）。
 * 跟随角色变化——布局在挂载后会用 getMe 刷新角色（可能已被超级管理员改过），
 * 只在挂载时判断一次并把元素从 DOM 里删掉的话，角色刷新后首屏的按钮与实际角色对不上。
 * 这只是界面上的隐藏，真正的权限由服务端每次按库里的角色判断。
 */
type RoleEl = HTMLElement & { __roleStop?: WatchStopHandle; __roleDisplay?: string; __roles?: readonly AdminRole[] }

export const vRole: Directive<RoleEl, readonly AdminRole[]> = {
  mounted(el, binding) {
    const auth = useAuthStore()
    el.__roles = binding.value ?? []
    el.__roleDisplay = el.style.display
    el.__roleStop = watch(
      () => auth.admin.role,
      () => {
        el.style.display = auth.hasRole(el.__roles ?? []) ? (el.__roleDisplay ?? '') : 'none'
      },
      { immediate: true },
    )
  },
  updated(el, binding) {
    el.__roles = binding.value ?? []
  },
  unmounted(el) {
    el.__roleStop?.()
  },
}

declare module 'vue' {
  interface GlobalDirectives {
    vRole: typeof vRole
  }
}
