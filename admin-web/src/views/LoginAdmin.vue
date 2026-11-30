<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import LoginCard from '@/components/LoginCard.vue'
import { getCaptcha, login } from '@/api/admin'
import type { CaptchaAnswer } from '@/types'
import { useAuthStore } from '@/stores/auth'
import { useAppsStore } from '@/stores/apps'

const auth = useAuthStore()
const appsStore = useAppsStore()
const router = useRouter()
const route = useRoute()

async function submit(username: string, password: string, captcha: CaptchaAnswer | null): Promise<void> {
  const r = await login(username, password, captcha)
  auth.setAdmin({ token: r.token, username: r.username, role: r.role })
  appsStore.reset()
  ElMessage.success('登录成功')
  const redirect =
    typeof route.query.redirect === 'string' && route.query.redirect.startsWith('/admin')
      ? route.query.redirect
      : '/admin/dashboard'
  await router.replace(redirect)
}
</script>

<template>
  <LoginCard
    variant="admin"
    title="管理后台"
    subtitle="使用管理员账号登录 AuthSys 管理后台"
    :submit="submit"
    :get-captcha="getCaptcha"
    switch-text="我是代理商，去代理后台登录 →"
    switch-to="/agent/login"
  />
</template>
