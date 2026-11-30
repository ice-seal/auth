/**
 * 路由表（菜单由此生成）。与 router/index.ts 分开，避免布局组件与路由实例循环引用。
 * meta.group 为侧边栏分组名；同组的路由在数组中连续排列，分组按首次出现的顺序显示。
 */
import type { Component } from 'vue'
import type { RouteRecordRaw } from 'vue-router'
import {
  Bell,
  Box,
  CircleClose,
  Connection,
  Document,
  Odometer,
  Setting,
  Tickets,
  Cpu,
  Files,
  ChatDotRound,
  Upload,
  Promotion,
  User,
  UserFilled,
  Money,
  Monitor,
  Grid,
  Key,
  Lock,
  Plus,
  Share,
  Wallet,
} from '@element-plus/icons-vue'
import type { AdminRole, AgentCap } from '@/types'

declare module 'vue-router' {
  interface RouteMeta {
    /** 菜单 / 页面标题 */
    title?: string
    /** 菜单图标 */
    icon?: Component
    /** 侧边栏分组名；不填 = 顶部不分组区域 */
    group?: string
    /** 允许访问的管理员角色；不填 = 所有管理员 */
    roles?: AdminRole[]
    /** 所属后台 */
    scope?: 'admin' | 'agent'
    /** 代理端需要的能力；缺少时菜单隐藏 */
    cap?: AgentCap
    /** 无需登录 */
    public?: boolean
    /** 不在侧边栏显示（例如从别处跳入的子页） */
    hidden?: boolean
  }
}

/** 管理后台子路由（侧边栏菜单按此顺序生成） */
export const adminChildren: RouteRecordRaw[] = [
  {
    path: 'dashboard',
    name: 'admin-dashboard',
    component: () => import('@/views/admin/Dashboard.vue'),
    meta: { title: '概览', icon: Odometer },
  },

  {
    path: 'apps',
    name: 'admin-apps',
    component: () => import('@/views/admin/Apps.vue'),
    meta: { title: '应用管理', icon: Box, group: '应用与卡密' },
  },
  {
    path: 'card-types',
    name: 'admin-card-types',
    component: () => import('@/views/admin/CardTypes.vue'),
    meta: { title: '卡种管理', icon: Grid, group: '应用与卡密' },
  },
  {
    path: 'cards',
    name: 'admin-cards',
    component: () => import('@/views/admin/Cards.vue'),
    meta: { title: '卡密管理', icon: Key, group: '应用与卡密' },
  },
  {
    path: 'cards/import',
    name: 'admin-cards-import',
    component: () => import('@/views/admin/CardsImport.vue'),
    meta: { title: '导入卡密', icon: Upload, group: '应用与卡密', roles: ['super_admin', 'admin'] },
  },

  {
    path: 'vars',
    name: 'admin-vars',
    component: () => import('@/views/admin/Vars.vue'),
    meta: { title: '远程变量', icon: Tickets, group: '内容下发' },
  },
  {
    path: 'functions',
    name: 'admin-functions',
    component: () => import('@/views/admin/Functions.vue'),
    meta: { title: '云函数', icon: Cpu, group: '内容下发' },
  },
  {
    path: 'resources',
    name: 'admin-resources',
    component: () => import('@/views/admin/Resources.vue'),
    meta: { title: '资源文件', icon: Files, group: '内容下发' },
  },
  {
    path: 'announcements',
    name: 'admin-announcements',
    component: () => import('@/views/admin/Announcements.vue'),
    meta: { title: '公告', icon: Bell, group: '内容下发' },
  },

  {
    path: 'sessions',
    name: 'admin-sessions',
    component: () => import('@/views/admin/Sessions.vue'),
    meta: { title: '在线用户', icon: Monitor, group: '用户与安全' },
  },
  {
    path: 'messages',
    name: 'admin-messages',
    component: () => import('@/views/admin/Messages.vue'),
    meta: { title: '用户留言', icon: ChatDotRound, group: '用户与安全' },
  },
  {
    path: 'protection',
    name: 'admin-protection',
    component: () => import('@/views/admin/Protection.vue'),
    meta: { title: '防破解', icon: Lock, group: '用户与安全' },
  },
  {
    path: 'blacklist',
    name: 'admin-blacklist',
    component: () => import('@/views/admin/Blacklist.vue'),
    meta: { title: '黑名单', icon: CircleClose, group: '用户与安全' },
  },
  {
    path: 'logs',
    name: 'admin-logs',
    component: () => import('@/views/admin/Logs.vue'),
    meta: { title: '操作日志', icon: Document, group: '用户与安全' },
  },

  {
    path: 'agents',
    name: 'admin-agents',
    component: () => import('@/views/admin/Agents.vue'),
    meta: { title: '代理管理', icon: Share, group: '代理' },
  },
  {
    path: 'balance-logs',
    name: 'admin-balance-logs',
    component: () => import('@/views/admin/BalanceLogs.vue'),
    meta: { title: '余额流水', icon: Money, group: '代理' },
  },
  {
    path: 'agent-notices',
    name: 'admin-agent-notices',
    component: () => import('@/views/admin/AgentNotices.vue'),
    meta: { title: '代理端公告', icon: Promotion, group: '代理' },
  },

  {
    path: 'admins',
    name: 'admin-admins',
    component: () => import('@/views/admin/Admins.vue'),
    meta: { title: '管理员', icon: UserFilled, group: '系统', roles: ['super_admin'] },
  },
  {
    path: 'settings',
    name: 'admin-settings',
    component: () => import('@/views/admin/Settings.vue'),
    meta: { title: '系统设置', icon: Setting, group: '系统' },
  },
]

/** 代理后台子路由 */
export const agentChildren: RouteRecordRaw[] = [
  {
    path: 'dashboard',
    name: 'agent-dashboard',
    component: () => import('@/views/agent/Dashboard.vue'),
    meta: { title: '概览', icon: Odometer },
  },

  {
    path: 'make',
    name: 'agent-make',
    component: () => import('@/views/agent/MakeCards.vue'),
    meta: { title: '制卡', icon: Plus, group: '卡密' },
  },
  {
    path: 'cards',
    name: 'agent-cards',
    component: () => import('@/views/agent/Cards.vue'),
    meta: { title: '卡密管理', icon: Key, group: '卡密' },
  },
  {
    path: 'sessions',
    name: 'agent-sessions',
    component: () => import('@/views/agent/Sessions.vue'),
    meta: { title: '在线用户', icon: Monitor, group: '卡密', cap: 'online' },
  },

  {
    path: 'subs',
    name: 'agent-subs',
    component: () => import('@/views/agent/SubAgents.vue'),
    meta: { title: '下级代理', icon: Connection, group: '代理' },
  },
  {
    path: 'balance',
    name: 'agent-balance',
    component: () => import('@/views/agent/Balance.vue'),
    meta: { title: '余额流水', icon: Wallet, group: '代理' },
  },

  {
    path: 'logs',
    name: 'agent-logs',
    component: () => import('@/views/agent/Logs.vue'),
    meta: { title: '操作日志', icon: Document, group: '账户' },
  },
  {
    path: 'account',
    name: 'agent-account',
    component: () => import('@/views/agent/Account.vue'),
    meta: { title: '账户', icon: User, group: '账户' },
  },
]

/** 当前角色可见的菜单项 */
export function visibleMenus(children: RouteRecordRaw[], role: AdminRole | '' | null): RouteRecordRaw[] {
  return children.filter((r) => {
    if (r.meta?.hidden) return false
    const roles = r.meta?.roles
    return !roles || (role !== '' && role !== null && roles.includes(role))
  })
}
