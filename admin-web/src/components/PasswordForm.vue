<script setup lang="ts">
import { reactive, ref } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import type { PasswordChangeInput } from '@/types'

/** 修改自己的密码（管理端 / 代理端共用） */
const props = defineProps<{ submit: (body: PasswordChangeInput) => Promise<unknown> }>()

const formRef = ref<FormInstance>()
const saving = ref(false)
const form = reactive({ old_password: '', new_password: '', confirm: '' })

const rules: FormRules = {
  old_password: [{ required: true, message: '请输入原密码', trigger: 'blur' }],
  new_password: [
    { required: true, message: '请输入新密码', trigger: 'blur' },
    { min: 6, max: 64, message: '密码长度 6-64 位', trigger: 'blur' },
  ],
  confirm: [
    { required: true, message: '请再次输入新密码', trigger: 'blur' },
    {
      validator: (_r, v: string, cb) => (v !== form.new_password ? cb(new Error('两次输入的新密码不一致')) : cb()),
      trigger: 'blur',
    },
  ],
}

async function onSubmit(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  saving.value = true
  try {
    await props.submit({ old_password: form.old_password, new_password: form.new_password })
    ElMessage.success('密码已修改')
    formRef.value?.resetFields()
  } catch {
    /* http 层已提示 */
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-form ref="formRef" :model="form" :rules="rules" label-position="top" style="max-width: 440px">
    <el-form-item label="原密码" prop="old_password">
      <el-input
        v-model="form.old_password"
        type="password"
        show-password
        autocomplete="current-password"
        placeholder="输入当前登录密码"
      />
    </el-form-item>
    <el-form-item label="新密码" prop="new_password">
      <el-input
        v-model="form.new_password"
        type="password"
        show-password
        autocomplete="new-password"
        placeholder="6-64 位新密码"
      />
    </el-form-item>
    <el-form-item label="确认新密码" prop="confirm">
      <el-input
        v-model="form.confirm"
        type="password"
        show-password
        autocomplete="new-password"
        placeholder="再次输入新密码"
      />
    </el-form-item>
    <el-form-item style="margin-bottom: 0">
      <el-button type="primary" :loading="saving" @click="onSubmit">更新密码</el-button>
    </el-form-item>
  </el-form>
</template>
