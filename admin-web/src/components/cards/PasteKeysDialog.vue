<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { parseKeys } from './parseKeys'

/** 卡密管理页的「粘贴卡密」弹窗：识别出卡号后交给页面（只看这些卡）；关闭弹窗、刷新列表由页面做 */
const visible = defineModel<boolean>({ required: true })

const emit = defineEmits<{
  /** 识别出的卡号（已去重、转大写，至少 1 个） */
  apply: [keys: string[]]
}>()

const pasteText = ref('')
function applyPaste(): void {
  const keys = parseKeys(pasteText.value)
  if (!keys.length) {
    ElMessage.warning('没有识别到卡密')
    return
  }
  emit('apply', keys)
}
</script>

<template>
  <el-dialog v-model="visible" title="粘贴卡密" width="560px" :close-on-click-modal="false">
    <el-form label-position="top">
      <el-form-item label="卡密列表（每行一个，或逗号 / 空格分隔，最多 1000 个）">
        <el-input
          v-model="pasteText"
          type="textarea"
          :rows="11"
          class="mono"
          placeholder="DAY-XXXX-XXXX-XXXX-XXXX&#10;DAY-YYYY-YYYY-YYYY-YYYY"
        />
        <div class="hint">应用后列表只显示这些卡密，可勾选或直接对全部匹配项执行批量操作。</div>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" @click="applyPaste">应用筛选</el-button>
    </template>
  </el-dialog>
</template>
