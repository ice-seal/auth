<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import type { FormInstance, FormRules } from 'element-plus'
import { Connection, Key, Lock, Moon, Share, Sunny, Tickets, User } from '@element-plus/icons-vue'
import { ApiError } from '@/api/http'
import type { CaptchaAnswer, CaptchaInfo } from '@/types'
import { useTheme } from '@/composables/useTheme'

/**
 * AuthSys Atelier 登录页（管理端 / 代理端共用）：
 * 左侧深色建筑感微网格品牌展示区 + 右侧开阔画布与白瓷登录表单卡。
 */
const props = withDefaults(
  defineProps<{
    title: string
    subtitle: string
    submit: (username: string, password: string, captcha: CaptchaAnswer | null) => Promise<void>
    getCaptcha: () => Promise<CaptchaInfo>
    switchText: string
    switchTo: string
    variant?: 'admin' | 'agent'
  }>(),
  { variant: 'admin' },
)

const { mode, toggle: toggleTheme } = useTheme()

const FEATURES = {
  admin: [
    { icon: Key, title: '卡密与多设备绑定', desc: '卡种、批量生成、封禁 / 冻结 / 补时，每张卡可绑多台设备' },
    { icon: Share, title: '多级代理分销', desc: '授权与单价合一，代理按自己的单价扣余额制卡' },
    { icon: Tickets, title: '远程变量 · 云函数 · 资源', desc: '把关键算法与配置放在服务端，登录即下发' },
    { icon: Connection, title: '端到端加密协议', desc: 'ECDH 协商 + AES-GCM，服务端签名，防重放' },
  ],
  agent: [
    { icon: Key, title: '一键制卡', desc: '按我的单价扣余额，制卡后可复制 / 下载卡密' },
    { icon: Tickets, title: '卡密管理', desc: '查询、封禁、解绑，支持按时间与下级筛选' },
    { icon: Share, title: '发展下级', desc: '给下级授权卡种、定价、转余额，树形查看整条线' },
    { icon: Connection, title: '实时在线', desc: '查看自己子树的在线用户，必要时踢下线' },
  ],
} as const
const features = computed(() => FEATURES[props.variant])

const formRef = ref<FormInstance>()
const loading = ref(false)
const form = reactive({ username: '', password: '', captcha: '' })
const rules: FormRules = {
  username: [{ required: true, message: '请输入用户名', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
  captcha: [{ required: true, message: '请输入验证码', trigger: 'blur' }],
}

// ---------------------------------------------------------------- 验证码

const captcha = ref<CaptchaInfo | null>(null)
const showCaptcha = ref(false)
const captchaLoading = ref(false)
const captchaSrc = computed(() =>
  captcha.value?.svg ? 'data:image/svg+xml;utf8,' + encodeURIComponent(captcha.value.svg) : '',
)

async function refreshCaptcha(): Promise<void> {
  captchaLoading.value = true
  form.captcha = ''
  try {
    const c = await props.getCaptcha()
    captcha.value = c
    if (c.required) showCaptcha.value = true
    if (c.mode === 'off') showCaptcha.value = false
  } catch {
    /* 取不到验证码时不阻断登录：auto 模式下接口会再要求 */
  } finally {
    captchaLoading.value = false
  }
}
onMounted(refreshCaptcha)

function needCaptcha(e: unknown): boolean {
  const d = e instanceof ApiError ? (e.data as { need_captcha?: boolean } | undefined) : undefined
  return !!d?.need_captcha
}

async function onSubmit(): Promise<void> {
  if (!formRef.value) return
  const valid = await formRef.value.validate().catch(() => false)
  if (!valid) return
  loading.value = true
  try {
    const answer: CaptchaAnswer | null =
      showCaptcha.value && captcha.value?.id ? { id: captcha.value.id, code: form.captcha.trim() } : null
    await props.submit(form.username.trim(), form.password, answer)
  } catch (e) {
    form.password = ''
    if (needCaptcha(e)) showCaptcha.value = true
    if (showCaptcha.value) await refreshCaptcha()
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="login" :class="variant">
    <aside class="brand-panel">
      <div class="brand-grid-bg" aria-hidden="true" />
      <div class="brand-inner">
        <div class="brand-top">
          <div class="brand-logo">
            <span class="brand-emblem">
              <svg viewBox="0 0 32 32" width="38" height="38" aria-hidden="true">
                <rect width="32" height="32" rx="9" fill="currentColor" />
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
            <div class="brand-titles">
              <span class="brand-wordmark">AuthSys</span>
              <span class="brand-tagline">{{
                variant === 'agent' ? '多级代理分销与自助制卡台' : '网络验证与卡密授权管控台'
              }}</span>
            </div>
          </div>
        </div>

        <div class="brand-copy">
          <h2 class="brand-headline">
            {{ variant === 'agent' ? '代理分销，一个后台搞定' : '卡密网络验证，自部署可控' }}
          </h2>
          <p class="brand-sub">
            {{
              variant === 'agent'
                ? '制卡、管卡、发展下级、查流水。'
                : '卡密验证 · 多设备绑定 · 试用 · 远程变量 · 云函数 · 多级代理。'
            }}
          </p>
        </div>

        <ul class="features">
          <li v-for="f in features" :key="f.title">
            <span class="f-icon"
              ><el-icon :size="17"><component :is="f.icon" /></el-icon
            ></span>
            <div>
              <div class="f-title">{{ f.title }}</div>
              <div class="f-desc">{{ f.desc }}</div>
            </div>
          </li>
        </ul>

        <div class="brand-foot">AuthSys 网络验证系统</div>
      </div>
    </aside>

    <main class="form-panel">
      <button
        type="button"
        class="theme-btn"
        :aria-label="mode === 'dark' ? '切换到浅色模式' : '切换到深色模式'"
        @click="toggleTheme"
      >
        <el-icon :size="16"><Sunny v-if="mode === 'dark'" /><Moon v-else /></el-icon>
      </button>

      <div class="form-card">
        <div class="form-head">
          <div class="mini-logo">
            <svg viewBox="0 0 32 32" width="38" height="38" aria-hidden="true">
              <rect width="32" height="32" rx="9" fill="currentColor" />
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
          </div>
          <h1>{{ title }}</h1>
          <p class="muted">{{ subtitle }}</p>
        </div>

        <el-form
          ref="formRef"
          :model="form"
          :rules="rules"
          size="large"
          label-position="top"
          @submit.prevent="onSubmit"
        >
          <el-form-item prop="username" label="用户名">
            <el-input
              v-model="form.username"
              placeholder="请输入用户名"
              :prefix-icon="User"
              autocomplete="username"
              @keydown.enter="onSubmit"
            />
          </el-form-item>
          <el-form-item prop="password" label="密码">
            <el-input
              v-model="form.password"
              type="password"
              placeholder="请输入密码"
              :prefix-icon="Lock"
              show-password
              autocomplete="current-password"
              @keydown.enter="onSubmit"
            />
          </el-form-item>
          <el-form-item v-if="showCaptcha" prop="captcha" label="验证码">
            <div class="captcha-row">
              <el-input
                v-model="form.captcha"
                placeholder="4 位验证码"
                :prefix-icon="Key"
                maxlength="4"
                autocomplete="off"
                @keydown.enter="onSubmit"
              />
              <el-tooltip content="看不清？点击更换" placement="top">
                <img
                  v-if="captchaSrc"
                  :src="captchaSrc"
                  alt="验证码"
                  class="captcha-img"
                  :class="{ dim: captchaLoading }"
                  @click="refreshCaptcha"
                />
                <el-button v-else :loading="captchaLoading" @click="refreshCaptcha">获取验证码</el-button>
              </el-tooltip>
            </div>
          </el-form-item>
          <el-button type="primary" class="submit" size="large" :loading="loading" native-type="submit"
            >登 录</el-button
          >
        </el-form>

        <div class="switch-wrap">
          <span class="switch-line" />
          <span class="switch-label">入口切换</span>
          <span class="switch-line" />
        </div>
        <div class="switch">
          <router-link :to="switchTo">{{ switchText }}</router-link>
        </div>
      </div>
    </main>
  </div>
</template>

<style scoped>
.login {
  min-height: 100dvh;
  display: grid;
  grid-template-columns: minmax(400px, 45fr) minmax(420px, 55fr);
  background: var(--as-bg-page);
}

/* ---------------------------------------------------------------- 左侧建筑感深色品牌区 */
.brand-panel {
  position: relative;
  overflow: hidden;
  color: #f4f4f5;
  background: #0d162c;
  display: flex;
  align-items: stretch;
  padding: 44px 52px;
  border-right: 1px solid rgba(255, 255, 255, 0.06);
}
.login.agent .brand-panel {
  background: #0a2222;
}
.brand-grid-bg {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image:
    linear-gradient(to right, rgba(255, 255, 255, 0.035) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(255, 255, 255, 0.035) 1px, transparent 1px);
  background-size: 40px 40px;
  mask-image: radial-gradient(ellipse 85% 85% at 35% 35%, #000 45%, transparent 100%);
}
.brand-inner {
  position: relative;
  z-index: 1;
  max-width: 460px;
  margin: 0 auto;
  width: 100%;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 28px;
}
.brand-logo {
  display: flex;
  align-items: center;
  gap: 13px;
}
.brand-emblem {
  color: #2558b8;
  display: inline-flex;
  flex: none;
}
.login.agent .brand-emblem {
  color: #0d7a6f;
}
.brand-titles {
  display: flex;
  flex-direction: column;
  line-height: 1.2;
}
.brand-wordmark {
  font-family: var(--as-font-display);
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: #ffffff;
}
.brand-tagline {
  font-size: 12px;
  color: rgba(244, 244, 245, 0.62);
  margin-top: 3px;
}
.brand-headline {
  margin: 0 0 10px;
  font-size: 30px;
  line-height: 1.25;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: #ffffff;
}
.brand-sub {
  margin: 0;
  font-size: 14.5px;
  line-height: 1.65;
  color: rgba(244, 244, 245, 0.72);
}
.features {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 12px;
}
.features li {
  display: flex;
  gap: 14px;
  align-items: flex-start;
  padding: 14px 16px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.035);
  border: 1px solid rgba(255, 255, 255, 0.08);
}
.f-icon {
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 8px;
  background: rgba(76, 130, 247, 0.16);
  color: #8cb2fb;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.login.agent .f-icon {
  background: rgba(45, 212, 191, 0.15);
  color: #5eead4;
}
.f-title {
  font-weight: 600;
  font-size: 14px;
  color: #ffffff;
}
.f-desc {
  font-size: 12.5px;
  color: rgba(244, 244, 245, 0.66);
  margin-top: 3px;
  line-height: 1.5;
}
.brand-foot {
  font-size: 12px;
  color: rgba(244, 244, 245, 0.45);
}

/* ---------------------------------------------------------------- 右侧表单画布 */
.form-panel {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 24px;
  background-color: var(--as-bg-page);
  background-image: radial-gradient(var(--as-border) 1px, transparent 1px);
  background-size: 24px 24px;
}
.theme-btn {
  position: absolute;
  top: 20px;
  right: 20px;
  width: 36px;
  height: 36px;
  border: 1px solid var(--as-border);
  border-radius: 9px;
  background: var(--as-bg-card);
  color: var(--el-text-color-regular);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--as-shadow-card);
  transition:
    border-color 0.15s ease,
    color 0.15s ease;
}
.theme-btn:hover {
  color: var(--el-text-color-primary);
  border-color: var(--as-border-strong);
}
.form-card {
  width: 100%;
  max-width: 420px;
  background: var(--as-bg-card);
  border: 1px solid var(--as-border);
  border-radius: 16px;
  padding: 38px 36px 30px;
  box-shadow: var(--as-shadow-pop);
}
.form-head {
  text-align: center;
  margin-bottom: 26px;
}
.mini-logo {
  color: var(--el-color-primary);
  margin-bottom: 14px;
  display: inline-flex;
}
.login.agent .mini-logo {
  color: var(--as-agent-accent);
}
.form-head h1 {
  margin: 0 0 6px;
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.02em;
}
.form-head p {
  margin: 0;
  font-size: 13px;
}
.form-card :deep(.el-form-item__label) {
  font-size: 13px;
  font-weight: 600;
  padding-bottom: 5px;
  line-height: 20px;
}
.submit {
  width: 100%;
  height: 42px;
  margin-top: 6px;
  font-weight: 600;
  letter-spacing: 0.2em;
}
.login.agent .submit {
  --el-button-bg-color: #0d7a6f;
  --el-button-border-color: #0d7a6f;
  --el-button-hover-bg-color: #0a665c;
  --el-button-hover-border-color: #0a665c;
  --el-button-active-bg-color: #08554d;
  --el-button-active-border-color: #08554d;
}
.switch-wrap {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 22px 0 12px;
}
.switch-line {
  flex: 1;
  height: 1px;
  background: var(--as-border);
}
.switch-label {
  font-size: 11.5px;
  color: var(--el-text-color-placeholder);
}
.switch {
  text-align: center;
  font-size: 13px;
  font-weight: 500;
}
.captcha-row {
  display: flex;
  gap: 10px;
  width: 100%;
  align-items: center;
}
.captcha-img {
  height: 40px;
  width: 120px;
  border-radius: 8px;
  border: 1px solid var(--as-border);
  background: #fff;
  cursor: pointer;
  flex: none;
}
.captcha-img.dim {
  opacity: 0.5;
}

@media (max-width: 960px) {
  .login {
    grid-template-columns: 1fr;
  }
  .brand-panel {
    display: none;
  }
  .form-panel {
    padding: 64px 16px 28px;
    align-items: flex-start;
  }
  .form-card {
    padding: 30px 24px 24px;
  }
}
</style>
