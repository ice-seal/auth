<script setup lang="ts">
import { Check, CopyDocument } from '@element-plus/icons-vue'
import type { InstallResult } from '@/api/install'
import { copyText } from '@/utils/clipboard'

/** 安装向导第 5 步：安装完成，显示重启 / HTTP 提示与客户端接入凭证 */
defineProps<{
  result: InstallResult
  /** 刚创建的超级管理员用户名 */
  username: string
  /** 服务端为应用反代设置重启后是否已经回来 */
  restartDone: boolean
  /** 管理后台地址（以 /admin/ 结尾） */
  adminUrl: string
}>()

const isHttp = location.protocol === 'http:'
</script>

<template>
  <div class="done-banner">
    <span class="done-icon"
      ><el-icon :size="24"><Check /></el-icon
    ></span>
    <div>
      <h2>安装完成</h2>
      <p class="step-desc">
        超级管理员 <b class="mono">{{ username }}</b> 已就绪，请保存以下客户端接入凭证。
      </p>
    </div>
  </div>

  <el-alert
    v-if="result.restarting && !restartDone"
    type="info"
    :closable="false"
    show-icon
    title="服务端正在重启以应用反向代理设置，请稍候…"
    class="mb"
  />
  <el-alert
    v-if="result.restart_required"
    type="warning"
    :closable="false"
    show-icon
    title="反向代理设置需重启服务端生效"
    description="当前服务端为手动启动，未接入进程托管，请手动重启一次进程。"
    class="mb"
  />
  <el-alert
    v-if="isHttp"
    type="warning"
    :closable="false"
    show-icon
    title="当前正通过 HTTP 访问"
    description="客户端与服务端协议本身端到端加密不受影响；但管理后台登录密码在 HTTP 下为明文传输，正式环境建议配置 HTTPS（docs/DEPLOY.md 第 5 节）。"
    class="mb"
  />

  <div class="cred-card">
    <div class="cred-title">客户端接入凭证</div>
    <div class="cred-row">
      <span class="cred-label">服务器地址</span>
      <code class="cred-val">{{ adminUrl.replace(/\/admin\/$/, '') }}</code>
      <el-button
        size="small"
        link
        type="primary"
        :icon="CopyDocument"
        @click="copyText(adminUrl.replace(/\/admin\/$/, ''), '服务器地址已复制')"
        >复制</el-button
      >
    </div>
    <div v-if="result.app" class="cred-row">
      <span class="cred-label">应用 ID</span>
      <code class="cred-val">{{ result.app.app_id }}</code>
      <el-button
        size="small"
        link
        type="primary"
        :icon="CopyDocument"
        @click="copyText(result.app.app_id, '应用 ID 已复制')"
        >复制</el-button
      >
    </div>
    <div class="cred-row">
      <span class="cred-label">服务端签名公钥</span>
      <code class="cred-val key">{{ result.sign_pub }}</code>
      <el-button size="small" link type="primary" :icon="CopyDocument" @click="copyText(result.sign_pub, '公钥已复制')"
        >复制</el-button
      >
    </div>
  </div>
  <p class="hint" style="margin-bottom: 0">
    签名公钥需硬编码到客户端用于校验真伪，后续在后台「系统设置」页也可随时查看。接入文档见
    <code>sdk/cpp/README.md</code>。
  </p>
</template>

<style scoped src="./step-shared.css"></style>
<style scoped>
/* ---- Step 4: 完成与接入凭证 ---- */
.done-banner {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px 18px;
  border-radius: 12px;
  background: var(--el-color-success-light-9);
  border: 1px solid var(--el-color-success-light-7);
  margin-bottom: 16px;
}
.done-icon {
  width: 42px;
  height: 42px;
  border-radius: 9999px;
  background: var(--el-color-success);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.done-banner h2 {
  margin: 0 0 3px;
  font-size: 17px;
  color: var(--el-text-color-primary);
}
.cred-card {
  border: 1px solid var(--as-border);
  border-radius: 10px;
  overflow: hidden;
  margin-bottom: 14px;
}
.cred-title {
  padding: 10px 16px;
  background: var(--as-bg-subtle);
  border-bottom: 1px solid var(--as-border-subtle);
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}
.cred-row {
  display: grid;
  grid-template-columns: 118px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 11px 16px;
  background: var(--as-bg-card);
}
.cred-row + .cred-row {
  border-top: 1px solid var(--as-border-subtle);
}
.cred-label {
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}
.cred-val {
  min-width: 0;
  word-break: break-all;
}

@media (max-width: 680px) {
  .cred-row {
    grid-template-columns: 1fr auto;
  }
  .cred-label {
    grid-column: 1 / -1;
  }
}
</style>
