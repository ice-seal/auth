<script setup lang="ts">
import { computed, ref } from 'vue'
import { CopyDocument, Download } from '@element-plus/icons-vue'
import { copyText } from '@/utils/clipboard'

/** 生成 / 制卡结果：卡密文本框 + 复制 + 下载 */
const props = defineProps<{
  title: string
  keys: string[]
  /** 额外说明（例如本次扣费） */
  description?: string
  /** 下载 txt（带鉴权） */
  download: () => Promise<void>
}>()

const visible = defineModel<boolean>({ required: true })
const text = computed(() => props.keys.join('\n'))
const downloading = ref(false)

async function onDownload(): Promise<void> {
  downloading.value = true
  try {
    await props.download()
  } catch {
    /* http 层已提示 */
  } finally {
    downloading.value = false
  }
}
</script>

<template>
  <el-dialog v-model="visible" :title="title" width="580px" append-to-body :close-on-click-modal="false">
    <el-alert
      v-if="description"
      :title="description"
      type="success"
      :closable="false"
      show-icon
      style="margin-bottom: 12px"
    />
    <el-input :model-value="text" type="textarea" :rows="14" readonly class="keys-box" />
    <template #footer>
      <div class="result-foot">
        <span class="muted small"
          >共 <b class="num">{{ keys.length }}</b> 张卡密</span
        >
        <div class="toolbar">
          <el-button :icon="CopyDocument" @click="copyText(text, `已复制 ${keys.length} 张卡密`)">复制全部</el-button>
          <el-button :icon="Download" :loading="downloading" @click="onDownload">下载 txt</el-button>
          <el-button type="primary" @click="visible = false">完成</el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.result-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
</style>
