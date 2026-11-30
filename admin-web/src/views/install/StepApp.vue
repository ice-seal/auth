<script setup lang="ts">
import { ref } from 'vue'
import type { FormInstance, FormRules } from 'element-plus'
import { useInstallWizard } from './wizard'

/** 安装向导第 4 步：是否立即创建第一个应用，以及它的名称与应用 ID */
const { createApp, firstApp } = useInstallWizard()

const appForm = ref<FormInstance>()
const appRules: FormRules = {
  name: [{ required: true, message: '请输入应用名称', trigger: 'blur' }],
  app_id: [
    { required: true, message: '请输入应用 ID', trigger: 'blur' },
    { pattern: /^[A-Za-z0-9_-]{1,64}$/, message: '只能包含字母、数字、下划线和横线', trigger: 'blur' },
  ],
}

/** 给 Install.vue 的「完成安装」用：校验应用表单，不通过为 false（没勾「立即创建」时表单不存在，Install.vue 不会调） */
defineExpose({ validate: () => appForm.value?.validate().catch(() => false) })
</script>

<template>
  <div class="step-head">
    <h2>创建第一个应用</h2>
    <p class="step-desc">每个应用对应你的一款软件，卡密、版本更新与远程变量按应用完全隔离。</p>
  </div>
  <div class="toggle-tile mb">
    <div class="toggle-tile-meta">
      <span class="toggle-tile-title">立即创建首个应用</span>
      <span class="toggle-tile-desc">自动预置小时卡、天卡、周卡、月卡、永久卡等常用卡种；也可稍后在后台创建</span>
    </div>
    <el-switch v-model="createApp" />
  </div>
  <el-form v-if="createApp" ref="appForm" :model="firstApp" :rules="appRules" label-position="top" @submit.prevent>
    <div class="form-grid">
      <el-form-item label="应用名称" prop="name">
        <el-input v-model="firstApp.name" maxlength="100" placeholder="如：我的软件" />
      </el-form-item>
      <el-form-item label="应用 ID（客户端握手标识）" prop="app_id">
        <el-input v-model="firstApp.app_id" maxlength="64" class="mono" placeholder="如：myapp" />
        <div class="field-note">仅限字母、数字、下划线和横线，创建后不可修改。</div>
      </el-form-item>
    </div>
  </el-form>
</template>

<style scoped src="./step-shared.css"></style>
