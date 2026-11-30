<script setup lang="ts">
import { computed, ref } from 'vue'
import type { FormInstance, FormRules } from 'element-plus'
import { useInstallWizard } from './wizard'

/** 安装向导第 2 步：创建超级管理员（用户名、密码、密码强度提示） */
const { admin } = useInstallWizard()

const adminForm = ref<FormInstance>()
const adminRules: FormRules = {
  username: [
    { required: true, message: '请输入用户名', trigger: 'blur' },
    { pattern: /^[A-Za-z0-9_.@-]{1,64}$/, message: '只能包含字母、数字和 _ . @ -', trigger: 'blur' },
  ],
  password: [
    { required: true, message: '请设置密码', trigger: 'blur' },
    { min: 8, max: 128, message: '密码至少 8 位', trigger: 'blur' },
  ],
  confirm: [
    { required: true, message: '请再输入一次密码', trigger: 'blur' },
    {
      validator: (_r, v: string, cb) => (v === admin.password ? cb() : cb(new Error('两次输入的密码不一致'))),
      trigger: 'blur',
    },
  ],
}
const strength = computed(() => {
  const p = admin.password
  if (!p) return null
  let score = 0
  if (p.length >= 12) score++
  if (/[a-z]/.test(p) && /[A-Z]/.test(p)) score++
  if (/\d/.test(p)) score++
  if (/[^A-Za-z0-9]/.test(p)) score++
  if (p.length < 8) return { label: '太短', type: 'danger' as const, level: 1 }
  if (score <= 1) return { label: '弱', type: 'warning' as const, level: 2 }
  if (score <= 2) return { label: '中', type: 'primary' as const, level: 3 }
  return { label: '强', type: 'success' as const, level: 4 }
})

/** 给 Install.vue 的「下一步」用：校验这一步的表单，不通过为 false */
defineExpose({ validate: () => adminForm.value?.validate().catch(() => false) })
</script>

<template>
  <div class="step-head">
    <h2>创建超级管理员</h2>
    <p class="step-desc">用于登录管理后台的初始最高权限账号，后续可在「系统 → 管理员」中新增其他成员。</p>
  </div>
  <el-form ref="adminForm" :model="admin" :rules="adminRules" label-position="top" @submit.prevent>
    <div class="form-grid">
      <el-form-item label="管理员用户名" prop="username" class="span-2">
        <el-input v-model="admin.username" autocomplete="username" maxlength="64" placeholder="如 admin" />
      </el-form-item>
      <el-form-item label="登录密码" prop="password">
        <el-input
          v-model="admin.password"
          type="password"
          show-password
          autocomplete="new-password"
          maxlength="128"
          placeholder="至少 8 位"
        />
      </el-form-item>
      <el-form-item label="确认密码" prop="confirm">
        <el-input
          v-model="admin.confirm"
          type="password"
          show-password
          autocomplete="new-password"
          maxlength="128"
          placeholder="再次输入密码"
        />
      </el-form-item>
    </div>
    <div v-if="strength" class="strength-box">
      <div class="strength-bars" :class="`lvl-${strength.level}`">
        <span v-for="n in 4" :key="n" :class="{ on: n <= strength.level }" />
      </div>
      <div class="strength-meta">
        <span
          >密码强度：<el-tag :type="strength.type" size="small" effect="light">{{ strength.label }}</el-tag></span
        >
        <span class="muted">建议 12 位以上，混合大小写字母、数字与符号</span>
      </div>
    </div>
  </el-form>
</template>

<style scoped src="./step-shared.css"></style>
<style scoped>
/* ---- Step 1: 密码强度条 ---- */
.strength-box {
  padding: 12px 14px;
  border-radius: 9px;
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border-subtle);
}
.strength-bars {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  margin-bottom: 8px;
}
.strength-bars span {
  height: 4px;
  border-radius: 9999px;
  background: var(--as-border-strong);
  transition: background-color 0.2s ease;
}
.strength-bars.lvl-1 span.on {
  background: var(--el-color-danger);
}
.strength-bars.lvl-2 span.on {
  background: var(--el-color-warning);
}
.strength-bars.lvl-3 span.on {
  background: var(--el-color-primary);
}
.strength-bars.lvl-4 span.on {
  background: var(--el-color-success);
}
.strength-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--el-text-color-regular);
}
</style>
