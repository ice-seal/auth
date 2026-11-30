<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Check, Moon, Sunny } from '@element-plus/icons-vue'
import StepAdmin from './install/StepAdmin.vue'
import StepApp from './install/StepApp.vue'
import StepCode from './install/StepCode.vue'
import StepDone from './install/StepDone.vue'
import StepSecurity from './install/StepSecurity.vue'
import { provideInstallWizard } from './install/wizard'
import { ApiError } from '@/api/http'
import {
  checkInstall,
  finishInstall,
  type CaptchaMode,
  type InstallEnv,
  type InstallResult,
  type SettingKey,
} from '@/api/install'
import { useTheme } from '@/composables/useTheme'
import { markInstalled } from '@/router'

/**
 * 首次安装向导。这里放向导的外壳、步骤切换、各步骤的状态和提交；每一步的表单与显示在 install/ 下的步骤组件里：
 * 只读的数据用属性传给它们，要在表单里改的状态通过 provideInstallWizard 交给它们（见 install/wizard.ts）。
 */
const route = useRoute()
const router = useRouter()
const { mode, toggle: toggleTheme } = useTheme()

const STEPS = ['安装码', '管理员账号', '访问与安全', '第一个应用', '完成']
const step = ref(0)

// ---------------------------------------------------------------- 第 1 步：安装码
const code = ref(typeof route.query.code === 'string' ? route.query.code : '')
const env = ref<InstallEnv | null>(null)
const checking = ref(false)
const codeError = ref('')

async function verifyCode(): Promise<void> {
  if (!code.value.trim()) {
    codeError.value = '请输入安装码'
    return
  }
  checking.value = true
  codeError.value = ''
  try {
    const info = await checkInstall(code.value.trim())
    env.value = info
    settings.trust_proxy = info.current.trust_proxy || info.suggested_trust_proxy
    access.value = settings.trust_proxy ? 'proxy' : 'direct'
    if (isLocked('LOGIN_CAPTCHA')) settings.login_captcha = info.current.login_captcha
    if (isLocked('IP_GEO')) settings.ip_geo = info.current.ip_geo === 'ip-api' ? 'ip-api' : 'off'
    settings.log_retention_days = info.current.log_retention_days
    settings.log_retention_op_days = info.current.log_retention_op_days
  } catch (e) {
    if (e instanceof ApiError && e.code === 410) {
      markInstalled()
      await router.replace('/login')
      return
    }
    codeError.value = e instanceof Error ? e.message : '校验失败'
  } finally {
    checking.value = false
  }
}

const isLocked = (k: SettingKey): boolean => !!env.value?.locked.includes(k)

// ---------------------------------------------------------------- 第 2 步：管理员（adminStep 等是步骤组件，用来校验它里面的表单）
const adminStep = ref<InstanceType<typeof StepAdmin>>()
const admin = reactive({ username: 'admin', password: '', confirm: '' })

// ---------------------------------------------------------------- 第 3 步：访问与安全
const access = ref<'direct' | 'proxy'>('direct')
// 选了「经过反向代理」而地址还空着时，先填上最常见的本机反代
watch(access, (v) => {
  if (v === 'proxy' && !settings.trust_proxy.trim()) settings.trust_proxy = '127.0.0.1'
})
const securityStep = ref<InstanceType<typeof StepSecurity>>()
const settings = reactive({
  trust_proxy: '',
  login_captcha: 'always' as CaptchaMode,
  backup_passphrase: '',
  backup_confirm: '',
  ip_geo: 'off' as 'off' | 'ip-api',
  log_retention_days: 30,
  log_retention_op_days: 365,
})

// ---------------------------------------------------------------- 第 4 步：第一个应用
const appStep = ref<InstanceType<typeof StepApp>>()
const createApp = ref(true)
const firstApp = reactive({ name: '我的软件', app_id: 'myapp' })

// 第 2 - 4 步的表单在步骤组件里，改的是上面这几份状态
provideInstallWizard({ admin, access, settings, isLocked, createApp, firstApp })

// ---------------------------------------------------------------- 提交与完成
const submitting = ref(false)
const result = ref<InstallResult | null>(null)
const restartDone = ref(false)

async function next(): Promise<void> {
  if (step.value === 1 && !(await adminStep.value?.validate())) return
  if (step.value === 2 && !(await securityStep.value?.validate())) return
  step.value++
}

async function submit(): Promise<void> {
  if (createApp.value && !(await appStep.value?.validate())) return
  submitting.value = true
  try {
    result.value = await finishInstall({
      code: code.value.trim(),
      admin: { username: admin.username.trim(), password: admin.password },
      settings: {
        // 被环境变量 / .env 锁定的项服务端不采用向导里的值，这里也不提交（锁定值可能是 true，提交了反而过不了校验）
        trust_proxy: access.value === 'proxy' && !isLocked('TRUST_PROXY') ? settings.trust_proxy.trim() : '',
        login_captcha: settings.login_captcha,
        backup_passphrase: settings.backup_passphrase,
        ip_geo: settings.ip_geo,
        log_retention_days: settings.log_retention_days,
        log_retention_op_days: settings.log_retention_op_days,
      },
      app: createApp.value ? { app_id: firstApp.app_id.trim(), name: firstApp.name.trim() } : undefined,
    })
    markInstalled()
    step.value = 4
    if (result.value.restarting) void waitForRestart()
  } catch (e) {
    if (e instanceof ApiError && e.code === 410) {
      markInstalled()
      await router.replace('/login')
    }
  } finally {
    submitting.value = false
  }
}

/** 服务端为应用反代设置正在重启：先等它下线，再等它回来（最多 60 秒） */
async function waitForRestart(): Promise<void> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  await sleep(2500)
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch('/healthz', { cache: 'no-store' })
      if (r.ok) break
    } catch {
      /* 还没起来 */
    }
    await sleep(1000)
  }
  restartDone.value = true
}

const adminUrl = computed(() => `${location.origin}/admin/`)

onMounted(() => {
  if (code.value) void verifyCode()
})
</script>

<template>
  <div class="install">
    <div class="install-inner">
      <header class="install-head">
        <div class="brand">
          <svg class="brand-mark" width="38" height="38" viewBox="0 0 32 32" aria-hidden="true">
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
          <div>
            <h1>AuthSys 安装向导</h1>
            <p>几步完成初始化配置，后续均可在管理后台或配置文件中随时调整。</p>
          </div>
        </div>
        <div class="head-right">
          <el-tag v-if="env" type="info" effect="plain" round class="mono">v{{ env.version }}</el-tag>
          <button
            type="button"
            class="theme-btn"
            :aria-label="mode === 'dark' ? '切换到浅色模式' : '切换到深色模式'"
            @click="toggleTheme"
          >
            <el-icon :size="16"><Sunny v-if="mode === 'dark'" /><Moon v-else /></el-icon>
          </button>
        </div>
      </header>

      <section class="install-shell">
        <nav class="install-stepper" aria-label="安装步骤">
          <ol class="stepper-list">
            <li
              v-for="(s, idx) in STEPS"
              :key="s"
              class="stepper-item"
              :class="{ 'is-active': idx === step, 'is-done': idx < step }"
            >
              <span class="stepper-dot">
                <el-icon v-if="idx < step" :size="12"><Check /></el-icon>
                <span v-else class="num">{{ idx + 1 }}</span>
              </span>
              <span class="stepper-label">{{ s }}</span>
            </li>
          </ol>
        </nav>

        <div class="install-body">
          <!-- 1 安装码 -->
          <StepCode v-if="step === 0" v-model:code="code" :env="env" :code-error="codeError" @verify="verifyCode" />

          <!-- 2 管理员 -->
          <StepAdmin v-else-if="step === 1" ref="adminStep" />

          <!-- 3 访问与安全 -->
          <StepSecurity v-else-if="step === 2 && env" ref="securityStep" :env="env" />

          <!-- 4 第一个应用 -->
          <StepApp v-else-if="step === 3" ref="appStep" />

          <!-- 5 完成 -->
          <StepDone
            v-else-if="step === 4 && result"
            :result="result"
            :username="admin.username"
            :restart-done="restartDone"
            :admin-url="adminUrl"
          />
        </div>

        <footer class="install-foot-bar">
          <template v-if="step === 0">
            <span class="foot-tip">步骤 1 / {{ STEPS.length }} · 验证安装权限</span>
            <div class="actions">
              <el-button v-if="!env" type="primary" :loading="checking" @click="verifyCode">验证安装码</el-button>
              <el-button v-else type="primary" @click="step = 1">下一步</el-button>
            </div>
          </template>
          <template v-else-if="step === 1">
            <span class="foot-tip">步骤 2 / {{ STEPS.length }} · 管理员账号</span>
            <div class="actions">
              <el-button @click="step = 0">上一步</el-button>
              <el-button type="primary" @click="next">下一步</el-button>
            </div>
          </template>
          <template v-else-if="step === 2">
            <span class="foot-tip">步骤 3 / {{ STEPS.length }} · 访问与安全</span>
            <div class="actions">
              <el-button @click="step = 1">上一步</el-button>
              <el-button type="primary" @click="next">下一步</el-button>
            </div>
          </template>
          <template v-else-if="step === 3">
            <span class="foot-tip">步骤 4 / {{ STEPS.length }} · 初始应用</span>
            <div class="actions">
              <el-button @click="step = 2">上一步</el-button>
              <el-button type="primary" :loading="submitting" @click="submit">完成安装</el-button>
            </div>
          </template>
          <template v-else-if="step === 4 && result">
            <span class="foot-tip">初始化已完成</span>
            <div class="actions">
              <el-button type="primary" :disabled="result.restarting && !restartDone" @click="router.replace('/login')">
                进入管理后台
              </el-button>
            </div>
          </template>
        </footer>
      </section>

      <footer class="install-foot">
        管理后台地址：<code class="mono">{{ adminUrl }}</code
        >（建议加入书签）
      </footer>
    </div>
  </div>
</template>

<style scoped>
.install {
  min-height: 100dvh;
  background-color: var(--as-bg-page);
  background-image: radial-gradient(var(--as-border) 1px, transparent 1px);
  background-size: 24px 24px;
  padding: 36px 16px 32px;
}
.install-inner {
  max-width: 780px;
  margin: 0 auto;
}
.install-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 22px;
}
.brand {
  display: flex;
  gap: 14px;
  align-items: center;
  min-width: 0;
}
.brand-mark {
  color: var(--el-color-primary);
  flex: none;
}
.brand h1 {
  margin: 0;
  font-family: var(--as-font-display);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--el-text-color-primary);
}
.brand p {
  margin: 3px 0 0;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
.head-right {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex: none;
}
.theme-btn {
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

/* ---- 一体化向导壳 ---- */
.install-shell {
  background: var(--as-bg-card);
  border: 1px solid var(--as-border);
  border-radius: 16px;
  box-shadow: var(--as-shadow-pop);
  overflow: hidden;
}
.install-stepper {
  padding: 16px 28px;
  background: var(--as-bg-subtle);
  border-bottom: 1px solid var(--as-border-subtle);
}
.stepper-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}
.stepper-item {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--el-text-color-placeholder);
  font-size: 12.5px;
  font-weight: 500;
  min-width: 0;
}
.stepper-dot {
  width: 24px;
  height: 24px;
  border-radius: 9999px;
  border: 1.5px solid var(--as-border-strong);
  background: var(--as-bg-card);
  color: var(--el-text-color-secondary);
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  transition: all 0.18s ease;
}
.stepper-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stepper-item.is-active {
  color: var(--el-text-color-primary);
  font-weight: 600;
}
.stepper-item.is-active .stepper-dot {
  background: var(--el-color-primary);
  border-color: var(--el-color-primary);
  color: #ffffff;
  box-shadow: 0 0 0 3px var(--el-color-primary-light-8);
}
.stepper-item.is-done {
  color: var(--el-text-color-regular);
}
.stepper-item.is-done .stepper-dot {
  background: var(--el-color-success-light-9);
  border-color: var(--el-color-success);
  color: var(--el-color-success);
}

.install-body {
  padding: 28px 32px;
}

.install-foot-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 32px;
  background: var(--as-bg-subtle);
  border-top: 1px solid var(--as-border-subtle);
}
.foot-tip {
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}
.actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.install-foot {
  margin-top: 18px;
  text-align: center;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

@media (max-width: 680px) {
  .install-stepper {
    padding: 14px 16px;
  }
  .stepper-label {
    display: none;
  }
  .stepper-list {
    justify-items: center;
  }
  .install-body {
    padding: 20px 18px;
  }
  .install-foot-bar {
    padding: 14px 18px;
  }
}
</style>
