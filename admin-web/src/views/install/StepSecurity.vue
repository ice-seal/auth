<script setup lang="ts">
import { ref } from 'vue'
import type { FormInstance, FormRules } from 'element-plus'
import type { InstallEnv } from '@/api/install'
import { useInstallWizard } from './wizard'

/** 安装向导第 3 步：访问与安全（直连 / 反向代理、登录验证码、备份口令、IP 归属地与日志留存） */
defineProps<{
  /** 安装码校验通过后的环境信息 */
  env: InstallEnv
}>()

const { access, settings, isLocked } = useInstallWizard()

const securityForm = ref<FormInstance>()
/**
 * 反向代理地址写得对不对（和服务端 config.ts 的 trustProxyProblem 同一套规则，服务端还会再查一遍）：
 * 英文逗号分隔的 IP 或 CIDR 网段。写错的值会让服务端重启后起不来，所以在这一步就拦下。
 */
function trustProxyProblem(raw: string): string | null {
  const v = raw.trim()
  if (/[，、；;\s]/.test(v.replace(/\s*,\s*/g, ','))) return '多个地址之间用英文逗号分隔（不要用空格、中文逗号或分号）'
  const ipv4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/
  const ipv6 = /^[0-9a-fA-F:.]*:[0-9a-fA-F:.]*$/
  for (const part of v.split(',').map((x) => x.trim())) {
    if (!part) return '有空的一项（多了一个逗号？）'
    if (['loopback', 'linklocal', 'uniquelocal'].includes(part)) continue
    const [addr = '', prefix, ...rest] = part.split('/')
    const v4 = ipv4.test(addr)
    if ((!v4 && !ipv6.test(addr)) || rest.length)
      return `「${part}」不是 IP 地址或网段（本机的 Nginx 填 127.0.0.1；不能填域名或 localhost）`
    if (prefix !== undefined && !(/^\d{1,3}$/.test(prefix) && Number(prefix) >= 1 && Number(prefix) <= (v4 ? 32 : 128)))
      return `「${part}」的网段长度不对`
  }
  return null
}
const securityRules: FormRules = {
  trust_proxy: [
    {
      validator: (_r, v: string, cb) => {
        // 已经由环境变量 / .env 指定：这里只是展示，改不了也不提交，不校验（否则像 TRUST_PROXY=true 这样的值会卡住这一步）
        if (access.value === 'direct' || isLocked('TRUST_PROXY')) return cb()
        if (!v.trim()) return cb(new Error('请填写反向代理的 IP，本机的 Nginx 就是 127.0.0.1'))
        if (v.trim() === 'true') return cb(new Error('不要填 true：会信任客户端伪造的 X-Forwarded-For'))
        const problem = trustProxyProblem(v)
        if (problem) return cb(new Error(problem))
        cb()
      },
      trigger: 'blur',
    },
  ],
  backup_passphrase: [
    {
      validator: (_r, v: string, cb) => (!v || v.length >= 8 ? cb() : cb(new Error('至少 8 位，或者留空'))),
      trigger: 'blur',
    },
  ],
  backup_confirm: [
    {
      validator: (_r, v: string, cb) =>
        v === settings.backup_passphrase ? cb() : cb(new Error('两次输入的口令不一致')),
      trigger: 'blur',
    },
  ],
}

/** 给 Install.vue 的「下一步」用：校验这一步的表单，不通过为 false */
defineExpose({ validate: () => securityForm.value?.validate().catch(() => false) })
</script>

<template>
  <div class="step-head">
    <h2>访问与安全</h2>
    <p class="step-desc">根据你的部署拓扑与防护需求选择，不确定的保持默认即可。</p>
  </div>
  <el-form ref="securityForm" :model="settings" :rules="securityRules" label-position="top" @submit.prevent>
    <el-form-item label="客户端与浏览器连接方式">
      <div class="choice-grid cols-2" role="radiogroup" aria-label="客户端与浏览器连接方式">
        <button
          type="button"
          role="radio"
          :aria-checked="access === 'direct'"
          class="choice-card"
          :class="{ active: access === 'direct', disabled: isLocked('TRUST_PROXY') }"
          :disabled="isLocked('TRUST_PROXY')"
          @click="access = 'direct'"
        >
          <span class="choice-head">
            <span class="choice-title">直连服务端端口</span>
            <span class="choice-radio" />
          </span>
          <span class="choice-desc">客户端直接访问服务端监听端口（一键脚本默认）</span>
        </button>
        <button
          type="button"
          role="radio"
          :aria-checked="access === 'proxy'"
          class="choice-card"
          :class="{ active: access === 'proxy', disabled: isLocked('TRUST_PROXY') }"
          :disabled="isLocked('TRUST_PROXY')"
          @click="access = 'proxy'"
        >
          <span class="choice-head">
            <span class="choice-title">经过反向代理</span>
            <span class="choice-radio" />
          </span>
          <span class="choice-desc">前方挂载 Nginx、Caddy、宝塔面板或 CDN</span>
        </button>
      </div>
      <div v-if="env.via_proxy" class="field-note ok">检测到当前访问经由本机反向代理转发，已自动为你选中。</div>
      <div v-if="isLocked('TRUST_PROXY')" class="field-note">已在 server/.env 或环境变量中锁定，此处不可修改。</div>
    </el-form-item>

    <el-form-item v-if="access === 'proxy'" label="可信反向代理 IP" prop="trust_proxy">
      <el-input
        v-model="settings.trust_proxy"
        class="mono"
        placeholder="127.0.0.1"
        :disabled="isLocked('TRUST_PROXY')"
      />
      <div class="field-note">
        仅信任来自这些地址的 X-Forwarded-For，确保限流与黑名单拿到真实客户端 IP。本机反代填
        <code>127.0.0.1</code>，多个用逗号隔开，支持 CIDR。
      </div>
    </el-form-item>

    <el-form-item label="后台登录验证码">
      <div class="choice-grid cols-3" role="radiogroup" aria-label="后台登录验证码">
        <button
          type="button"
          role="radio"
          :aria-checked="settings.login_captcha === 'always'"
          class="choice-card"
          :class="{ active: settings.login_captcha === 'always', disabled: isLocked('LOGIN_CAPTCHA') }"
          :disabled="isLocked('LOGIN_CAPTCHA')"
          @click="settings.login_captcha = 'always'"
        >
          <span class="choice-head">
            <span class="choice-title">每次登录都要</span>
            <span class="choice-radio" />
          </span>
          <span class="choice-desc">公网部署推荐，防暴力破解</span>
        </button>
        <button
          type="button"
          role="radio"
          :aria-checked="settings.login_captcha === 'auto'"
          class="choice-card"
          :class="{ active: settings.login_captcha === 'auto', disabled: isLocked('LOGIN_CAPTCHA') }"
          :disabled="isLocked('LOGIN_CAPTCHA')"
          @click="settings.login_captcha = 'auto'"
        >
          <span class="choice-head">
            <span class="choice-title">连续失败触发</span>
            <span class="choice-radio" />
          </span>
          <span class="choice-desc">同账号连错 3 次后启用</span>
        </button>
        <button
          type="button"
          role="radio"
          :aria-checked="settings.login_captcha === 'off'"
          class="choice-card"
          :class="{ active: settings.login_captcha === 'off', disabled: isLocked('LOGIN_CAPTCHA') }"
          :disabled="isLocked('LOGIN_CAPTCHA')"
          @click="settings.login_captcha = 'off'"
        >
          <span class="choice-head">
            <span class="choice-title">关闭验证码</span>
            <span class="choice-radio" />
          </span>
          <span class="choice-desc">仅适合纯内网或受控环境</span>
        </button>
      </div>
    </el-form-item>

    <div class="form-grid">
      <el-form-item
        label="定时备份加密口令（可选）"
        prop="backup_passphrase"
        :class="{ 'span-2': !settings.backup_passphrase }"
      >
        <el-input
          v-model="settings.backup_passphrase"
          type="password"
          show-password
          autocomplete="new-password"
          placeholder="留空则备份不加密"
          :disabled="isLocked('BACKUP_PASSPHRASE')"
        />
        <div class="field-note">设置后每日自动备份会加密保存；<b>口令请妥善另行保管</b>，遗忘将无法解密恢复。</div>
      </el-form-item>
      <el-form-item v-if="settings.backup_passphrase" label="确认备份口令" prop="backup_confirm">
        <el-input
          v-model="settings.backup_confirm"
          type="password"
          show-password
          autocomplete="new-password"
          placeholder="再次输入口令"
        />
      </el-form-item>
    </div>

    <el-collapse class="more">
      <el-collapse-item title="更多高级设置（IP 归属地与日志留存）" name="more">
        <div class="form-grid">
          <el-form-item class="span-2">
            <div class="toggle-tile">
              <div class="toggle-tile-meta">
                <span class="toggle-tile-title">在线用户与日志显示 IP 归属地</span>
                <span class="toggle-tile-desc">将用户 IP 发送至 ip-api.com 查询（明文 HTTP），默认关闭</span>
              </div>
              <el-switch
                v-model="settings.ip_geo"
                active-value="ip-api"
                inactive-value="off"
                :disabled="isLocked('IP_GEO')"
              />
            </div>
          </el-form-item>
          <el-form-item label="客户端日志保留天数（0 = 永久）">
            <el-input-number
              v-model="settings.log_retention_days"
              :min="0"
              :max="36500"
              controls-position="right"
              :disabled="isLocked('LOG_RETENTION_DAYS')"
              class="w-full"
            />
          </el-form-item>
          <el-form-item label="后台操作记录保留天数（0 = 永久）">
            <el-input-number
              v-model="settings.log_retention_op_days"
              :min="0"
              :max="36500"
              controls-position="right"
              :disabled="isLocked('LOG_RETENTION_OP_DAYS')"
              class="w-full"
            />
          </el-form-item>
        </div>
      </el-collapse-item>
    </el-collapse>
  </el-form>
</template>

<style scoped src="./step-shared.css"></style>
<style scoped>
/* ---- Step 2: 卡片式单选组 ---- */
.choice-grid {
  display: grid;
  gap: 12px;
  width: 100%;
}
.choice-grid.cols-2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.choice-grid.cols-3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.choice-card {
  text-align: left;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--as-border);
  background: var(--as-bg-card);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-family: inherit;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    box-shadow 0.15s ease;
}
.choice-card:hover:not(:disabled) {
  border-color: var(--as-border-strong);
  background: var(--as-bg-subtle);
}
.choice-card.active {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  box-shadow: 0 0 0 1px var(--el-color-primary) inset;
}
.choice-card.disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.choice-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.choice-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}
.choice-radio {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  border: 1.5px solid var(--as-border-strong);
  background: var(--as-bg-card);
  flex: none;
  position: relative;
}
.choice-card.active .choice-radio {
  border-color: var(--el-color-primary);
}
.choice-card.active .choice-radio::after {
  content: '';
  position: absolute;
  inset: 3px;
  border-radius: 50%;
  background: var(--el-color-primary);
}
.choice-desc {
  font-size: 12px;
  line-height: 1.5;
  color: var(--el-text-color-secondary);
}
.more {
  margin-top: 6px;
}

@media (max-width: 680px) {
  .choice-grid.cols-2,
  .choice-grid.cols-3 {
    grid-template-columns: 1fr;
  }
}
</style>
