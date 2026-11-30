<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import LoginCard from '@/components/LoginCard.vue'
import { getCaptcha, login } from '@/api/agent'
import type { CaptchaAnswer } from '@/types'
import { useAuthStore } from '@/stores/auth'
import { useAgentMeStore } from '@/stores/agentMe'
import { clearAgentNoticeMarks } from '@/utils/agentNotices'

const auth = useAuthStore()
const meStore = useAgentMeStore()
const router = useRouter()
const route = useRoute()

async function submit(username: string, password: string, captcha: CaptchaAnswer | null): Promise<void> {
  const r = await login(username, password, captcha)
  auth.setAgent({ token: r.token, username: r.username, nickname: r.nickname })
  clearAgentNoticeMarks()
  meStore.reset()
  ElMessage.success('登录成功')
  const redirect =
    typeof route.query.redirect === 'string' &&
    route.query.redirect.startsWith('/agent/') &&
    !route.query.redirect.startsWith('/agent/login')
      ? route.query.redirect
      : '/agent/dashboard'
  await router.replace(redirect)
}
</script>

<template>
  <LoginCard
    variant="agent"
    title="代理后台"
    subtitle="使用代理商账号登录 AuthSys 代理后台"
    :submit="submit"
    :get-captcha="getCaptcha"
    switch-text="← 我是管理员，去管理后台登录"
    switch-to="/login"
  />
</template>
