<script setup lang="ts">
import type { InstallEnv } from '@/api/install'

/** 安装向导第 1 步：输入安装码；校验通过后显示服务端的环境信息。校验本身在 Install.vue 里（verify 事件） */
defineProps<{
  /** 校验通过后的环境信息；null = 还没校验通过 */
  env: InstallEnv | null
  /** 安装码输入框下的错误提示 */
  codeError: string
}>()

const code = defineModel<string>('code', { required: true })

const emit = defineEmits<{
  /** 回车 / 提交：请 Install.vue 校验安装码 */
  verify: []
}>()

const SUPERVISOR_LABEL: Record<string, string> = {
  systemd: 'systemd 服务（开机自启，崩溃自动重启）',
  windows: 'Windows 计划任务（开机自启，崩溃自动重启）',
  pm2: 'pm2',
}
</script>

<template>
  <div class="step-head">
    <h2>输入安装码</h2>
    <p class="step-desc">
      安装码用于验证服务器所有权，可在安装脚本末行输出、服务端启动日志或数据目录的
      <code>install.code</code> 文件中查看。
    </p>
  </div>
  <el-form label-position="top" @submit.prevent="emit('verify')">
    <el-form-item label="一次性安装码" :error="codeError">
      <el-input
        v-model="code"
        placeholder="XXXX-XXXX-XXXX-XXXX"
        size="large"
        class="mono code-input"
        clearable
        @keyup.enter="emit('verify')"
      />
    </el-form-item>
  </el-form>

  <template v-if="env">
    <el-alert type="success" :closable="false" show-icon title="安装码校验通过，服务端运行正常" class="mb" />
    <div class="env-grid">
      <div class="env-cell">
        <span class="env-label">服务端版本</span>
        <span class="env-val mono">v{{ env.version }} · Node {{ env.node }}</span>
      </div>
      <div class="env-cell">
        <span class="env-label">运行平台</span>
        <span class="env-val mono">{{ env.platform }}</span>
      </div>
      <div class="env-cell">
        <span class="env-label">监听地址</span>
        <span class="env-val mono">{{ env.listen }}</span>
      </div>
      <div class="env-cell">
        <span class="env-label">进程托管</span>
        <span class="env-val">
          {{ SUPERVISOR_LABEL[env.supervisor] || '未托管（手动启动，退出后需手动重启）' }}
        </span>
      </div>
      <div class="env-cell span-2">
        <span class="env-label">数据目录</span>
        <span class="env-val mono">{{ env.data_dir }}</span>
      </div>
    </div>
  </template>
</template>

<style scoped src="./step-shared.css"></style>
<style scoped>
/* ---- Step 0: 环境检查网格 ---- */
.code-input :deep(input) {
  letter-spacing: 0.08em;
  font-weight: 600;
}
.env-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  background: var(--as-border-subtle);
  border: 1px solid var(--as-border-subtle);
  border-radius: 10px;
  overflow: hidden;
}
.env-cell {
  background: var(--as-bg-card);
  padding: 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.env-cell.span-2 {
  grid-column: 1 / -1;
}
.env-label {
  font-size: 11.5px;
  color: var(--el-text-color-secondary);
}
.env-val {
  font-size: 13px;
  font-weight: 500;
  color: var(--el-text-color-primary);
  word-break: break-all;
}

@media (max-width: 680px) {
  .env-grid {
    grid-template-columns: 1fr;
  }
}
</style>
