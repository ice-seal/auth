<script setup lang="ts">
import { onMounted } from 'vue'
import PageHeader from '@/components/PageHeader.vue'
import PasswordForm from '@/components/PasswordForm.vue'
import { changePassword } from '@/api/agent'
import { useAgentMeStore } from '@/stores/agentMe'
import { useAuthStore } from '@/stores/auth'
import type { PasswordChangeInput } from '@/types'
import { agentStatus, fmtMoney, fmtTime } from '@/utils/format'

const meStore = useAgentMeStore()
const auth = useAuthStore()
/** 改密后旧 token 失效，换用接口返回的新 token */
async function submitPassword(body: PasswordChangeInput): Promise<void> {
  const r = await changePassword(body)
  if (r?.token) auth.setAgent({ ...auth.agent, token: r.token })
}
onMounted(() => {
  meStore.refresh()
})
</script>

<template>
  <div>
    <PageHeader title="账户" description="我的代理资料与登录密码。级别、下级上限、到期时间由上级设置。" />

    <div class="grid">
      <el-card v-loading="meStore.loading" shadow="never" header="账户信息">
        <template v-if="meStore.me">
          <div class="profile-head">
            <span class="profile-avatar">{{
              (meStore.me.nickname || meStore.me.username || '?').slice(0, 1).toUpperCase()
            }}</span>
            <div class="profile-id">
              <div class="profile-name">{{ meStore.me.nickname || meStore.me.username }}</div>
              <div class="muted small mono">
                {{ meStore.me.username }} · {{ meStore.me.level }} 级代理 · 上级：{{ meStore.me.parent_name ?? '平台' }}
              </div>
            </div>
            <el-tag :type="agentStatus(meStore.me).type" size="small" effect="light">{{
              agentStatus(meStore.me).label
            }}</el-tag>
          </div>
          <dl class="info-grid">
            <div>
              <dt>账户余额</dt>
              <dd class="num balance">¥{{ fmtMoney(meStore.me.balance) }}</dd>
            </div>
            <div>
              <dt>累计卡密</dt>
              <dd class="num">{{ meStore.me.cards_total }}</dd>
            </div>
            <div>
              <dt>下级名额</dt>
              <dd class="num">{{ meStore.me.sub_count }} / {{ meStore.me.max_sub_agents }}</dd>
            </div>
            <div>
              <dt>到期时间</dt>
              <dd class="num">{{ meStore.me.expire_at === null ? '永久' : fmtTime(meStore.me.expire_at) }}</dd>
            </div>
            <div>
              <dt>创建时间</dt>
              <dd class="num">{{ fmtTime(meStore.me.created_at) }}</dd>
            </div>
            <div>
              <dt>最后登录</dt>
              <dd class="num">
                {{ fmtTime(meStore.me.last_login_at)
                }}<span v-if="meStore.me.last_ip" class="muted small"> · {{ meStore.me.last_ip }}</span>
              </dd>
            </div>
          </dl>
        </template>
      </el-card>

      <el-card shadow="never" header="修改密码">
        <PasswordForm :submit="submitPassword" />
      </el-card>
    </div>
  </div>
</template>

<style scoped>
.grid {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(340px, 2fr);
  gap: 20px;
  align-items: start;
}
.profile-head {
  display: flex;
  align-items: center;
  gap: 14px;
  padding-bottom: 16px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--as-border-subtle);
}
.profile-avatar {
  width: 44px;
  height: 44px;
  border-radius: 11px;
  background: var(--as-agent-accent-soft);
  color: var(--as-agent-accent);
  border: 1px solid var(--as-agent-accent-border);
  font-family: var(--as-font-display);
  font-size: 17px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.profile-id {
  min-width: 0;
  flex: 1;
}
.profile-name {
  font-family: var(--as-font-display);
  font-weight: 700;
  font-size: 16px;
  color: var(--el-text-color-primary);
}
.info-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.info-grid > div {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  border-radius: 9px;
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border-subtle);
}
.info-grid dt {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.info-grid dd {
  margin: 0;
  font-weight: 600;
  font-size: 14px;
  color: var(--el-text-color-primary);
}
.info-grid dd.balance {
  font-family: var(--as-font-display);
  font-size: 18px;
  color: var(--as-agent-accent);
}
@media (max-width: 960px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 600px) {
  .info-grid {
    grid-template-columns: 1fr;
  }
}
</style>
