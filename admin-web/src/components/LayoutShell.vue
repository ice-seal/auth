<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, type RouteRecordRaw } from 'vue-router'
import { ArrowDown, Expand, Fold, Menu as MenuIcon, Moon, Sunny, SwitchButton } from '@element-plus/icons-vue'
import type { TagType } from '@/utils/format'
import { useTheme } from '@/composables/useTheme'

/**
 * AuthSys Atelier 应用壳：分组侧边栏（可折叠 / 小屏抽屉）+ 微毛玻璃吸顶栏 + 内容区。
 * 管理端 / 代理端共用，通过 accent 区分品牌徽标色彩；侧边栏品牌区下方插槽承载「当前应用选择器」。
 */
const props = withDefaults(
  defineProps<{
    /** 侧边栏主品牌名 */
    brand: string
    /** 顶栏面包屑第一级 */
    brandShort?: string
    /** 路由前缀，例如 /admin */
    basePath: string
    menus: RouteRecordRaw[]
    username: string
    tagLabel?: string
    tagType?: TagType
    /** 品牌色倾向：admin 为北欧深蓝，agent 为深松青徽标区分 */
    accent?: 'admin' | 'agent'
  }>(),
  { accent: 'admin' },
)

const emit = defineEmits<{ logout: [] }>()

defineSlots<{
  /** 顶栏右侧、账号前的内容（例如代理余额） */
  'header-extra'?: () => unknown
  /** 侧边栏品牌区下方（例如当前应用选择器） */
  'sidebar-extra'?: () => unknown
}>()

const route = useRoute()
const { mode, toggle: toggleTheme } = useTheme()

// ---------------------------------------------------------------- 折叠 / 小屏

const COLLAPSE_KEY = 'authsys_sidebar_collapsed'
const collapsed = ref(false)
try {
  collapsed.value = localStorage.getItem(COLLAPSE_KEY) === '1'
} catch {
  /* 隐私模式 */
}
watch(collapsed, (v) => {
  try {
    localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0')
  } catch {
    /* 忽略 */
  }
})

const mq = typeof window !== 'undefined' ? window.matchMedia('(max-width: 960px)') : null
const mobile = ref(mq?.matches ?? false)
const drawer = ref(false)
function onMq(e: MediaQueryListEvent): void {
  mobile.value = e.matches
  if (!e.matches) drawer.value = false
}
onMounted(() => mq?.addEventListener('change', onMq))
onBeforeUnmount(() => mq?.removeEventListener('change', onMq))
watch(
  () => route.path,
  () => (drawer.value = false),
)

function onToggle(): void {
  if (mobile.value) drawer.value = !drawer.value
  else collapsed.value = !collapsed.value
}

const iconOnly = computed(() => collapsed.value && !mobile.value)

// ---------------------------------------------------------------- 品牌标题拆行

const brandSub = computed(() => props.brandShort ?? (props.accent === 'agent' ? '代理后台' : '管理后台'))

// ---------------------------------------------------------------- 菜单分组

interface MenuItem {
  index: string
  title: string
  icon?: RouteRecordRaw['meta'] extends infer M ? (M extends { icon?: infer I } ? I : never) : never
}
interface MenuGroup {
  name: string
  items: MenuItem[]
}

const groups = computed<MenuGroup[]>(() => {
  const out: MenuGroup[] = []
  for (const r of props.menus) {
    const name = r.meta?.group ?? ''
    let g = out[out.length - 1]
    if (!g || g.name !== name) {
      g = { name, items: [] }
      out.push(g)
    }
    g.items.push({ index: `${props.basePath}/${r.path}`, title: r.meta?.title ?? r.path, icon: r.meta?.icon })
  }
  return out
})

const active = computed(() => route.path)
const pageTitle = computed(() => route.meta.title ?? '')
const pageGroup = computed(() => route.meta.group ?? '')
const avatarText = computed(() => (props.username || '?').slice(0, 1).toUpperCase())

function onUserCommand(cmd: string | number | object): void {
  if (cmd === 'logout') emit('logout')
}
</script>

<template>
  <div class="shell" :class="[accent, { collapsed: iconOnly, mobile }]">
    <!-- 小屏抽屉遮罩 -->
    <transition name="fade">
      <div v-if="mobile && drawer" class="overlay" @click="drawer = false" />
    </transition>

    <aside class="aside" :class="{ open: drawer }">
      <div class="brand">
        <span class="logo" aria-hidden="true">
          <svg viewBox="0 0 32 32" width="32" height="32">
            <rect width="32" height="32" rx="8" fill="currentColor" />
            <path d="M16 6.5l7.5 2.8v5.7c0 4.8-3.2 8.9-7.5 10.5-4.3-1.6-7.5-5.7-7.5-10.5V9.3z" fill="#fff" />
            <path
              d="M12.6 16l2.4 2.4 4.4-4.8"
              stroke="currentColor"
              stroke-width="2.2"
              fill="none"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </span>
        <div v-show="!iconOnly" class="brand-meta">
          <span class="brand-name">AuthSys</span>
          <span class="brand-sub">{{ brandSub }}</span>
        </div>
      </div>

      <div v-if="$slots['sidebar-extra']" v-show="!iconOnly" class="sidebar-extra">
        <slot name="sidebar-extra" />
      </div>

      <el-scrollbar class="menu-scroll">
        <el-menu
          :default-active="active"
          :collapse="iconOnly"
          :collapse-transition="false"
          router
          class="menu"
          :popper-offset="12"
        >
          <template v-for="g in groups" :key="g.name || '__top'">
            <div v-if="g.name" class="group-title" :class="{ line: iconOnly }">
              <span v-show="!iconOnly">{{ g.name }}</span>
            </div>
            <el-menu-item v-for="m in g.items" :key="m.index" :index="m.index">
              <el-icon v-if="m.icon"><component :is="m.icon" /></el-icon>
              <template #title>{{ m.title }}</template>
            </el-menu-item>
          </template>
        </el-menu>
      </el-scrollbar>

      <div class="aside-foot">
        <el-tooltip :content="iconOnly ? '展开侧边栏' : '折叠侧边栏'" placement="right" :disabled="mobile">
          <button
            type="button"
            class="icon-btn foot-btn"
            :aria-label="iconOnly ? '展开侧边栏' : '折叠侧边栏'"
            @click="onToggle"
          >
            <el-icon :size="16"><Expand v-if="iconOnly" /><Fold v-else /></el-icon>
            <span v-show="!iconOnly" class="foot-text">收起侧边栏</span>
          </button>
        </el-tooltip>
      </div>
    </aside>

    <div class="main-wrap">
      <header class="topbar">
        <div class="topbar-left">
          <button v-if="mobile" type="button" class="icon-btn" aria-label="菜单" @click="onToggle">
            <el-icon :size="18"><MenuIcon /></el-icon>
          </button>
          <nav class="crumbs" aria-label="面包屑">
            <span v-if="!mobile" class="crumb muted">{{ brandSub }}</span>
            <span v-if="!mobile && pageGroup" class="sep">/</span>
            <span v-if="!mobile && pageGroup" class="crumb muted">{{ pageGroup }}</span>
            <span v-if="!mobile" class="sep">/</span>
            <span class="crumb current">{{ pageTitle }}</span>
          </nav>
        </div>
        <div class="topbar-right">
          <slot name="header-extra" />
          <el-tooltip :content="mode === 'dark' ? '切换到浅色模式' : '切换到深色模式'" placement="bottom">
            <button
              type="button"
              class="icon-btn theme-toggle"
              :aria-label="mode === 'dark' ? '切换到浅色模式' : '切换到深色模式'"
              @click="toggleTheme"
            >
              <el-icon :size="16"><Sunny v-if="mode === 'dark'" /><Moon v-else /></el-icon>
            </button>
          </el-tooltip>
          <el-dropdown trigger="click" @command="onUserCommand">
            <button type="button" class="user-btn">
              <span class="avatar">{{ avatarText }}</span>
              <span class="user-name">{{ username }}</span>
              <el-tag v-if="tagLabel" :type="tagType ?? 'info'" size="small" effect="light" class="user-tag">{{
                tagLabel
              }}</el-tag>
              <el-icon class="caret"><ArrowDown /></el-icon>
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item disabled>
                  <span class="dd-user"
                    >{{ username }}<span v-if="tagLabel" class="muted"> · {{ tagLabel }}</span></span
                  >
                </el-dropdown-item>
                <el-dropdown-item command="logout" divided>
                  <el-icon><SwitchButton /></el-icon>退出登录
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </header>

      <main class="content">
        <router-view v-slot="{ Component }">
          <div :key="String(route.name ?? route.path)" class="page page-enter">
            <component :is="Component" />
          </div>
        </router-view>
      </main>
    </div>
  </div>
</template>

<style scoped>
.shell {
  height: 100%;
  display: flex;
  background: var(--as-bg-page);
}

/* ---------------------------------------------------------------- 侧边栏 */
.aside {
  width: var(--as-sidebar-w);
  flex: none;
  display: flex;
  flex-direction: column;
  background: var(--as-bg-sidebar);
  border-right: 1px solid var(--as-border);
  transition:
    width 0.2s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.22s ease;
  overflow: hidden;
  z-index: 20;
}
.shell.collapsed .aside {
  width: var(--as-sidebar-w-collapsed);
}
.shell.mobile .aside {
  position: fixed;
  top: 0;
  bottom: 0;
  left: 0;
  width: 268px;
  transform: translateX(-100%);
  box-shadow: none;
  z-index: 2001;
}
.shell.mobile .aside.open {
  transform: none;
  box-shadow: var(--as-shadow-pop);
}
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(14, 17, 22, 0.5);
  backdrop-filter: blur(2px);
  z-index: 2000;
}
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

.brand {
  height: var(--as-topbar-h);
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 0 18px;
  white-space: nowrap;
  flex-shrink: 0;
  border-bottom: 1px solid var(--as-border-subtle);
}
.logo {
  color: var(--el-color-primary);
  display: inline-flex;
  flex: none;
  width: 32px;
  justify-content: center;
}
.shell.agent .logo {
  color: var(--as-agent-accent);
}
.brand-meta {
  display: flex;
  flex-direction: column;
  line-height: 1.15;
  min-width: 0;
}
.brand-name {
  font-family: var(--as-font-display);
  font-weight: 700;
  font-size: 15px;
  letter-spacing: -0.02em;
  color: var(--el-text-color-primary);
}
.brand-sub {
  font-size: 11px;
  font-weight: 500;
  color: var(--el-text-color-secondary);
  margin-top: 2px;
}
.shell.collapsed .brand {
  padding: 0;
  justify-content: center;
}

.sidebar-extra {
  padding: 12px 14px 8px;
}

.menu-scroll {
  flex: 1;
  min-height: 0;
}
.menu {
  border-right: none;
  padding: 8px 12px 14px;
  --el-menu-bg-color: transparent;
  --el-menu-text-color: var(--el-text-color-regular);
  --el-menu-hover-text-color: var(--el-text-color-primary);
  --el-menu-hover-bg-color: var(--as-bg-subtle);
  --el-menu-active-color: #ffffff;
  --el-menu-item-height: 39px;
  --el-menu-base-level-padding: 12px;
  --el-menu-icon-width: 20px;
}
.menu:not(.el-menu--collapse) {
  width: 100%;
}
.menu.el-menu--collapse {
  padding-left: 12px;
  padding-right: 12px;
}
.menu :deep(.el-menu-item) {
  border-radius: var(--as-radius-sm);
  margin: 2px 0;
  font-weight: 500;
  font-size: 13.5px;
  transition:
    background-color 0.14s ease,
    color 0.14s ease,
    box-shadow 0.14s ease;
}
.menu :deep(.el-menu-item .el-icon) {
  font-size: 16px;
  color: var(--el-text-color-secondary);
  transition: color 0.14s ease;
}
.menu :deep(.el-menu-item:hover .el-icon) {
  color: var(--el-text-color-primary);
}
.menu :deep(.el-menu-item.is-active) {
  background: var(--as-menu-active-bg);
  color: var(--as-menu-active-color);
  font-weight: 600;
  box-shadow: var(--as-menu-active-shadow);
}
.menu :deep(.el-menu-item.is-active:hover) {
  background: var(--as-menu-active-bg);
  color: var(--as-menu-active-color);
}
.menu :deep(.el-menu-item.is-active .el-icon) {
  color: var(--as-menu-active-icon);
}
.shell.agent .menu :deep(.el-menu-item.is-active) {
  background: var(--as-agent-menu-active-bg);
  color: var(--as-agent-menu-active-color);
  box-shadow: var(--as-agent-menu-active-shadow);
}
.shell.agent .menu :deep(.el-menu-item.is-active:hover) {
  background: var(--as-agent-menu-active-bg);
  color: var(--as-agent-menu-active-color);
}
.shell.agent .menu :deep(.el-menu-item.is-active .el-icon) {
  color: var(--as-agent-menu-active-icon);
}
.menu.el-menu--collapse :deep(.el-menu-item) {
  justify-content: center;
  padding: 0 !important;
}
.menu.el-menu--collapse :deep(.el-menu-item .el-icon) {
  margin: 0;
}
.group-title {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--el-text-color-placeholder);
  padding: 16px 12px 6px;
  white-space: nowrap;
}
.group-title.line {
  padding: 10px 10px 6px;
}
.group-title.line::before {
  content: '';
  display: block;
  height: 1px;
  background: var(--as-border);
}

.aside-foot {
  flex: none;
  border-top: 1px solid var(--as-border-subtle);
  padding: 10px 12px;
}
.foot-btn {
  width: 100%;
  justify-content: flex-start;
  gap: 10px;
  padding: 0 12px;
  color: var(--el-text-color-secondary);
}
.shell.collapsed .foot-btn {
  justify-content: center;
  padding: 0;
}
.foot-text {
  font-size: 13px;
  font-weight: 500;
}

/* ---------------------------------------------------------------- 主区域 */
.main-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.topbar {
  height: var(--as-topbar-h);
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 24px 0 22px;
  background: var(--as-bg-topbar);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--as-border);
  position: sticky;
  top: 0;
  z-index: 10;
}
.topbar-left,
.topbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.crumbs {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  white-space: nowrap;
  overflow: hidden;
}
.crumb.current {
  font-weight: 600;
  color: var(--el-text-color-primary);
}
.sep {
  color: var(--el-text-color-placeholder);
  font-size: 12px;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 34px;
  min-width: 34px;
  border: 1px solid transparent;
  border-radius: var(--as-radius-sm);
  background: transparent;
  color: var(--el-text-color-regular);
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease,
    border-color 0.15s ease;
}
.icon-btn:hover {
  background: var(--as-bg-subtle);
  color: var(--el-text-color-primary);
}
.theme-toggle {
  border-color: var(--as-border);
  background: var(--as-bg-card);
}
.theme-toggle:hover {
  border-color: var(--as-border-strong);
  background: var(--as-bg-subtle);
}

.user-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 10px 0 4px;
  border: 1px solid var(--as-border);
  border-radius: 9999px;
  background: var(--as-bg-card);
  color: var(--el-text-color-primary);
  cursor: pointer;
  font: inherit;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}
.user-btn:hover {
  border-color: var(--as-border-strong);
  background: var(--as-bg-subtle);
}
.avatar {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--el-color-primary);
  color: #ffffff;
  font-family: var(--as-font-display);
  font-weight: 700;
  font-size: 12.5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.shell.agent .avatar {
  background: var(--as-agent-accent);
}
.user-name {
  font-weight: 600;
  font-size: 13px;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.user-tag {
  border-radius: 9999px;
}
.caret {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.dd-user {
  font-size: 12px;
}

.content {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--as-page-pad);
}
.page {
  max-width: 1520px;
  margin: 0 auto;
}

@media (max-width: 960px) {
  .content {
    padding: 16px;
  }
  .topbar {
    padding: 0 14px;
  }
  .user-btn {
    padding-right: 6px;
  }
  .user-name,
  .user-tag {
    display: none;
  }
}
</style>
