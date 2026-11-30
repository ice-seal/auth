<script setup lang="ts">
import { LIMITS } from '@limits'
import { computed, reactive, ref } from 'vue'
import { ElMessage, ElTableColumn } from 'element-plus'
import { Promotion, Search } from '@element-plus/icons-vue'
import CurrentAppTag from '@/components/CurrentAppTag.vue'
import PageHeader from '@/components/PageHeader.vue'
import FilterBar from '@/components/FilterBar.vue'
import Pager from '@/components/Pager.vue'
import { deleteMessage, listMessages, replyMessage, sendMessage, setMessageStatus } from '@/api/admin'
import { usePagedList } from '@/composables/usePagedList'
import { useAppScope } from '@/composables/useAppScope'
import { useAppsStore } from '@/stores/apps'
import { useAuthStore } from '@/stores/auth'
import { WRITE_ROLES } from '@/directives/role'
import type { MessageQuery, MessageStatus, Paged, UserMessage } from '@/types'
import { fmtTime } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'

const appsStore = useAppsStore()
const auth = useAuthStore()
const canWrite = computed(() => auth.hasRole(WRITE_ROLES))
const Col = ElTableColumn<UserMessage>

const filters = reactive<{ status: MessageStatus | ''; q: string }>({ status: 'pending', q: '' })
const buildQuery = (): MessageQuery => ({ app_id: appId.value, status: filters.status, q: filters.q.trim() })
const { items, total, page, pageSize, loading, load, search, onPageChange, onSizeChange, last } = usePagedList(
  listMessages,
  buildQuery,
)
const pending = computed(() => (last.value as (Paged<UserMessage> & { pending?: number }) | null)?.pending ?? 0)
/** 只看侧边栏当前应用的留言；切换应用回到第一页重新查询 */
const { appId } = useAppScope(search)

const STATUS: Record<MessageStatus, { label: string; type: 'warning' | 'success' | 'info' }> = {
  pending: { label: '待处理', type: 'warning' },
  replied: { label: '已回复', type: 'success' },
  closed: { label: '已关闭', type: 'info' },
}

// ---------------------------------------------------------------- 回复

const dialog = ref(false)
const current = ref<UserMessage | null>(null)
const replyText = ref('')
const saving = ref(false)

function openReply(m: UserMessage): void {
  current.value = m
  replyText.value = m.reply ?? ''
  dialog.value = true
}

async function sendReply(): Promise<void> {
  if (!current.value) return
  if (!replyText.value.trim()) {
    ElMessage.warning('请输入回复内容')
    return
  }
  saving.value = true
  try {
    await replyMessage(current.value.id, replyText.value.trim())
    ElMessage.success('已回复，用户下次打开留言即可看到')
    dialog.value = false
    load()
  } catch {
    /* http 层已提示 */
  } finally {
    saving.value = false
  }
}

// ---------------------------------------------------------------- 后台主动发消息

const sendVisible = ref(false)
const sending = ref(false)
const sendForm = reactive<{ app_id: string; card_key: string; content: string }>({
  app_id: '',
  card_key: '',
  content: '',
})
/** 发给当前应用下的某张卡（从某条留言「再发」时沿用那条留言的应用） */
function openSend(m?: UserMessage): void {
  if (!appId.value && !m) {
    ElMessage.warning('请先创建应用')
    return
  }
  Object.assign(sendForm, { app_id: m?.app_id ?? appId.value, card_key: m?.card_key ?? '', content: '' })
  sendVisible.value = true
}
async function doSend(): Promise<void> {
  if (!sendForm.app_id || !sendForm.card_key.trim() || !sendForm.content.trim()) {
    ElMessage.warning('应用、卡密、内容都要填')
    return
  }
  sending.value = true
  try {
    await sendMessage({ app_id: sendForm.app_id, card_key: sendForm.card_key.trim(), content: sendForm.content.trim() })
    ElMessage.success('已发送，用户打开留言即可看到')
    sendVisible.value = false
    load()
  } catch {
    /* http 层已提示 */
  } finally {
    sending.value = false
  }
}

async function setStatus(m: UserMessage, status: MessageStatus): Promise<void> {
  try {
    await setMessageStatus(m.id, status)
    load()
  } catch {
    /* http 层已提示 */
  }
}

async function remove(m: UserMessage): Promise<void> {
  if (!(await confirmAction('删除这条留言？用户端也看不到了。', { danger: true }))) return
  try {
    await deleteMessage(m.id)
    ElMessage.success('已删除')
    load()
  } catch {
    /* http 层已提示 */
  }
}
</script>

<template>
  <div>
    <PageHeader title="用户留言">
      <template #title-extra>
        <CurrentAppTag />
        <el-tag v-if="pending" type="warning" size="small" effect="light" round>待处理 {{ pending }}</el-tag>
      </template>
      <template #description>
        当前应用的用户留言。客户端登录后用 <code>sendFeedback(内容, 联系方式)</code> 留言，这里回复后用户在客户端
        <code>listFeedback()</code> 里能看到。每张卡每天最多 20 条。
      </template>
      <template #actions>
        <el-button v-role="WRITE_ROLES" type="primary" :icon="Promotion" @click="openSend()">发消息给用户</el-button>
      </template>
    </PageHeader>

    <FilterBar>
      <el-form-item label="状态">
        <el-select v-model="filters.status" style="width: 120px">
          <el-option label="全部" value="" />
          <el-option label="待处理" value="pending" />
          <el-option label="已回复" value="replied" />
          <el-option label="已关闭" value="closed" />
        </el-select>
      </el-form-item>
      <el-form-item label="关键词">
        <el-input
          v-model="filters.q"
          placeholder="卡密 / 联系方式 / 内容 / IP"
          clearable
          style="width: 240px"
          @keyup.enter="search"
        />
      </el-form-item>
      <template #actions>
        <el-button type="primary" :icon="Search" @click="search">查询</el-button>
      </template>
    </FilterBar>

    <section class="data-card">
      <el-table v-loading="loading" :data="items" empty-text="没有符合条件的留言">
        <Col label="时间" width="136">
          <template #default="{ row }: { row: UserMessage }"
            ><span class="num muted">{{ fmtTime(row.created_at) }}</span></template
          >
        </Col>
        <Col label="应用" min-width="88">
          <template #default="{ row }: { row: UserMessage }">{{ appsStore.nameOf(row.app_id) }}</template>
        </Col>
        <Col label="卡密" min-width="156">
          <template #default="{ row }: { row: UserMessage }">
            <span v-if="row.card_key" class="mono">{{ row.card_key }}</span>
            <el-tag v-else size="small" type="info">试用</el-tag>
            <el-tag v-if="row.from_admin" size="small" type="primary" effect="plain" class="ml">后台发送</el-tag>
          </template>
        </Col>
        <Col prop="contact" label="联系方式" min-width="96" show-overflow-tooltip />
        <Col label="内容" min-width="180">
          <template #default="{ row }: { row: UserMessage }"
            ><span class="pre">{{ row.content }}</span></template
          >
        </Col>
        <Col label="状态" width="76" align="center">
          <template #default="{ row }: { row: UserMessage }"
            ><el-tag size="small" :type="STATUS[row.status].type">{{ STATUS[row.status].label }}</el-tag></template
          >
        </Col>
        <Col label="回复" min-width="156">
          <template #default="{ row }: { row: UserMessage }">
            <div v-if="row.reply" class="pre">
              {{ row.reply }}
              <div class="muted small">{{ row.replied_by }} · {{ fmtTime(row.replied_at) }}</div>
            </div>
            <span v-else class="muted">-</span>
          </template>
        </Col>
        <Col prop="ip" label="IP" width="108" class-name="num" />
        <Col v-if="canWrite" label="操作" width="132" fixed="right">
          <template #default="{ row }: { row: UserMessage }">
            <el-button v-if="!row.from_admin" size="small" link type="primary" @click="openReply(row)">{{
              row.reply ? '改回复' : '回复'
            }}</el-button>
            <el-button v-else-if="row.card_key" size="small" link type="primary" @click="openSend(row)">再发</el-button>
            <el-button v-if="row.status !== 'closed'" size="small" link @click="setStatus(row, 'closed')"
              >关闭</el-button
            >
            <el-button v-else size="small" link @click="setStatus(row, 'pending')">重开</el-button>
            <el-button size="small" link type="danger" @click="remove(row)">删除</el-button>
          </template>
        </Col>
      </el-table>
      <div class="data-card-foot">
        <Pager
          :total="total"
          :page="page"
          :page-size="pageSize"
          @page-change="onPageChange"
          @size-change="onSizeChange"
        />
      </div>
    </section>

    <el-dialog v-model="sendVisible" title="发消息给用户" width="560px" :close-on-click-modal="false">
      <div class="dialog-ctx">
        <span class="dialog-ctx-label">目标应用</span>
        <span class="fixed-app">{{ appsStore.nameOf(sendForm.app_id) }}</span>
        <span class="muted mono small">{{ sendForm.app_id }}</span>
      </div>
      <!-- 只有一个单行输入框的表单：浏览器在里面按回车会直接提交、整页刷新，对话框和已经输入的内容都没了 -->
      <el-form label-position="top" @submit.prevent>
        <el-form-item label="接收卡密"
          ><el-input v-model="sendForm.card_key" class="mono" placeholder="输入收消息用户的卡密"
        /></el-form-item>
        <el-form-item label="消息内容"
          ><el-input
            v-model="sendForm.content"
            type="textarea"
            :rows="5"
            :maxlength="LIMITS.message.contentMax"
            show-word-limit
            placeholder="用户在客户端「留言」里能看到"
        /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="sendVisible = false">取消</el-button>
        <el-button type="primary" :loading="sending" @click="doSend">发送</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="dialog" title="回复留言" width="560px" :close-on-click-modal="false">
      <div v-if="current" class="quote">
        <div class="quote-meta">
          <span class="mono">{{ current.card_key || '试用用户' }}</span>
          <span class="muted">·</span>
          <span class="muted">{{ current.contact || '未留联系方式' }}</span>
          <span class="muted num quote-time">{{ fmtTime(current.created_at) }}</span>
        </div>
        <div class="pre quote-body">{{ current.content }}</div>
      </div>
      <el-form label-position="top">
        <el-form-item label="回复内容">
          <el-input
            v-model="replyText"
            type="textarea"
            :rows="5"
            :maxlength="LIMITS.message.replyMax"
            show-word-limit
            placeholder="回复内容，用户在客户端能看到"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="sendReply">发送回复</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.ml {
  margin-left: 4px;
}
.quote {
  margin-bottom: 16px;
  padding: 12px 14px;
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border-subtle);
  border-left: 3px solid var(--el-color-primary);
  border-radius: 9px;
}
.quote-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
  margin-bottom: 6px;
}
.quote-time {
  margin-left: auto;
}
.quote-body {
  font-size: 13.5px;
  color: var(--el-text-color-primary);
  line-height: 1.6;
}
</style>
