<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessageBox } from 'element-plus'
import { Wallet } from '@element-plus/icons-vue'
import LayoutShell from '@/components/LayoutShell.vue'
import { agentChildren } from '@/router/routes'
import { useAgentCaps } from '@/composables/useAgentCaps'
import { useAuthStore } from '@/stores/auth'
import { useAgentMeStore } from '@/stores/agentMe'
import { fmtMoney } from '@/utils/format'
import { clearAgentNoticeMarks } from '@/utils/agentNotices'

const auth = useAuthStore()
const meStore = useAgentMeStore()
const router = useRouter()
const { has } = useAgentCaps()

/** 缺少对应能力（route meta.cap）的菜单隐藏 */
const menus = computed(() => agentChildren.filter((r) => !r.meta?.hidden && (!r.meta?.cap || has(r.meta.cap))))

const displayName = computed(() => auth.agent.nickname || auth.agent.username)
const levelLabel = computed(() => (meStore.me ? `${meStore.me.level} 级代理` : '代理'))

onMounted(() => {
  meStore.refresh()
})

async function logout(): Promise<void> {
  try {
    await ElMessageBox.confirm('确定退出登录？', '提示', { type: 'warning' })
  } catch {
    return
  }
  auth.clearAgent()
  clearAgentNoticeMarks()
  meStore.reset()
  router.replace('/agent/login')
}
</script>

<template>
  <LayoutShell
    brand="AuthSys 代理后台"
    brand-short="代理后台"
    base-path="/agent"
    accent="agent"
    :menus="menus"
    :username="displayName"
    :tag-label="levelLabel"
    tag-type="success"
    @logout="logout"
  >
    <template #header-extra>
      <router-link v-if="meStore.me" to="/agent/balance" class="balance">
        <el-icon><Wallet /></el-icon>
        <span class="balance-label">余额</span>
        <b class="mono">¥{{ fmtMoney(meStore.me.balance) }}</b>
      </router-link>
    </template>
  </LayoutShell>
</template>

<style scoped>
.balance {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 13px;
  border-radius: 9999px;
  background: var(--as-agent-accent-soft);
  border: 1px solid var(--as-agent-accent-border);
  color: var(--as-agent-accent);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  transition: filter 0.15s ease;
}
.balance:hover {
  color: var(--as-agent-accent);
  filter: brightness(0.97);
}
.balance b {
  font-weight: 700;
  font-size: 13.5px;
}
@media (max-width: 960px) {
  .balance-label {
    display: none;
  }
  .balance {
    padding: 0 10px;
  }
}
</style>
