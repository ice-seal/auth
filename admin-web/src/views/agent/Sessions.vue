<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElTableColumn } from 'element-plus'
import { Refresh, Search } from '@element-plus/icons-vue'
import PageHeader from '@/components/PageHeader.vue'
import FilterBar from '@/components/FilterBar.vue'
import { batchCards, kickSession, kickSessions, listMyApps, listSessions } from '@/api/agent'
import { useAgentCaps } from '@/composables/useAgentCaps'
import type { AgentAppOption, OnlineSession } from '@/types'
import { fmtTime, shortHwid } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'
import { askBanUntil } from '@/utils/cardActions'

/** 自己子树的卡的在线会话（需要 online 能力） */
const { has, loaded } = useAgentCaps()
const allowed = computed(() => has('online'))
const Col = ElTableColumn<OnlineSession>

const apps = ref<AgentAppOption[]>([])
const appName = (id: string): string => apps.value.find((a) => a.app_id === id)?.name ?? id

const appId = ref('')
/** 匹配卡号 / 机器码 / IP（服务端筛选） */
const keyword = ref('')
const selected = ref<OnlineSession[]>([])
const list = ref<OnlineSession[]>([])
const loading = ref(false)
const now = ref(Date.now())
let timer: number | undefined

/** 应用筛选在前端完成（下拉含会话中出现的其他应用） */
const shown = computed(() => (appId.value ? list.value.filter((s) => s.appId === appId.value) : list.value))
/** 下拉：有权限的应用 + 会话中出现的其他应用 */
const appOptions = computed(() => {
  const ids = new Set(apps.value.map((a) => a.app_id))
  const extra = [...new Set(list.value.map((s) => s.appId))].filter((id) => !ids.has(id))
  return [
    ...apps.value.map((a) => ({ value: a.app_id, label: a.name })),
    ...extra.map((id) => ({ value: id, label: id })),
  ]
})

async function load(): Promise<void> {
  if (!allowed.value) return
  loading.value = true
  try {
    list.value = await listSessions({ q: keyword.value.trim() || undefined })
    now.value = Date.now()
  } catch {
    /* http 层已提示 */
  } finally {
    loading.value = false
  }
}

watch(
  allowed,
  (v) => {
    if (v) load()
  },
  { immediate: true },
)

onMounted(async () => {
  timer = window.setInterval(() => (now.value = Date.now()), 1000)
  try {
    apps.value = await listMyApps()
  } catch {
    /* http 层已提示 */
  }
})
onBeforeUnmount(() => window.clearInterval(timer))

async function kick(s: OnlineSession): Promise<void> {
  if (!(await confirmAction(`将卡密 ${s.cardKey ?? ''} 的会话踢下线？`, { danger: true }))) return
  try {
    await kickSession(s.id)
    ElMessage.success('已标记踢出，下次心跳生效')
    load()
  } catch {
    /* http 层已提示 */
  }
}

/** 批量踢下线 */
async function kickSelected(): Promise<void> {
  const ids = selected.value.map((s) => s.id)
  if (!ids.length) return
  if (!(await confirmAction(`将选中的 ${ids.length} 个会话踢下线？`, { danger: true }))) return
  try {
    const r = await kickSessions(ids)
    ElMessage.success(`已标记踢出 ${r.kicked} 个会话，下次心跳生效`)
    load()
  } catch {
    /* http 层已提示 */
  }
}

/** 封禁该会话的卡密（需要 ban 能力） */
async function banCard(s: OnlineSession): Promise<void> {
  if (!s.cardKey) return
  const params = await askBanUntil(1, { allowFreeze: has('freeze') })
  if (!params) return
  try {
    await batchCards({ keys: [s.cardKey], action: 'ban', ...params })
    ElMessage.success('已封禁')
    load()
  } catch {
    /* http 层已提示 */
  }
}

function ago(s: OnlineSession): { text: string; stale: boolean } {
  const sec = Math.max(0, Math.floor((now.value - s.lastSeen) / 1000))
  return { text: `${sec} 秒前`, stale: sec > 90 }
}
</script>

<template>
  <div>
    <el-result
      v-if="loaded && !allowed"
      icon="warning"
      title="没有「在线用户」能力"
      sub-title="如需查看在线用户，请联系上级开通。"
    />
    <template v-else>
      <PageHeader title="在线用户" description="我和下级制的卡当前在线的会话；踢下线在下一次心跳生效。">
        <template #title-extra>
          <el-tag type="success" round effect="light"><i class="dot" />{{ shown.length }} 在线</el-tag>
        </template>
        <template #actions>
          <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        </template>
      </PageHeader>

      <FilterBar>
        <el-form-item label="应用">
          <el-select v-model="appId" filterable style="width: 200px">
            <el-option label="全部应用" value="" />
            <el-option v-for="a in appOptions" :key="a.value" :label="a.label" :value="a.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="关键词">
          <el-input
            v-model="keyword"
            placeholder="卡号 / 机器码 / IP"
            clearable
            style="width: 240px"
            @keyup.enter="load"
            @clear="load"
          />
        </el-form-item>
        <template #actions>
          <el-button type="primary" :icon="Search" @click="load">查询</el-button>
        </template>
      </FilterBar>

      <section class="data-card">
        <div class="data-card-bar">
          <el-tag :type="selected.length ? 'primary' : 'info'" size="small" effect="light" round
            >已选 {{ selected.length }} 项</el-tag
          >
          <el-button size="small" type="danger" plain :disabled="!selected.length" @click="kickSelected">
            批量踢下线{{ selected.length ? `（${selected.length}）` : '' }}
          </el-button>
          <span class="spacer"
            >共 <b class="num">{{ shown.length }}</b> 个在线会话</span
          >
        </div>
        <el-table
          v-loading="loading"
          :data="shown"
          row-key="id"
          empty-text="当前没有在线用户"
          @selection-change="(rows: OnlineSession[]) => (selected = rows)"
        >
          <Col type="selection" width="42" />
          <Col label="卡密" min-width="156">
            <template #default="{ row }: { row: OnlineSession }"
              ><span class="mono key">{{ row.cardKey }}</span></template
            >
          </Col>
          <Col label="应用" min-width="86">
            <template #default="{ row }: { row: OnlineSession }">{{ appName(row.appId) }}</template>
          </Col>
          <Col label="版本" width="66">
            <template #default="{ row }: { row: OnlineSession }"
              ><span class="num">{{ row.version || '-' }}</span></template
            >
          </Col>
          <Col prop="ip" label="IP" min-width="118" class-name="num" />
          <Col label="机器码" min-width="106">
            <template #default="{ row }: { row: OnlineSession }"
              ><span class="mono" :title="row.hwid ?? ''">{{ shortHwid(row.hwid) }}</span></template
            >
          </Col>
          <Col label="登录时间" min-width="134">
            <template #default="{ row }: { row: OnlineSession }"
              ><span class="num muted">{{ fmtTime(row.createdAt) }}</span></template
            >
          </Col>
          <Col label="最后心跳" min-width="114">
            <template #default="{ row }: { row: OnlineSession }">
              <span :class="ago(row).stale ? 'muted' : ''" class="num">{{ ago(row).text }}</span>
              <el-tag v-if="row.kickedCode" type="warning" size="small" class="ml">待下线</el-tag>
            </template>
          </Col>
          <Col label="操作" :width="has('ban') ? 132 : 84" fixed="right">
            <template #default="{ row }: { row: OnlineSession }">
              <el-button size="small" link type="danger" @click="kick(row)">踢下线</el-button>
              <el-button
                v-if="has('ban') && !row.trial && row.cardKey"
                size="small"
                link
                type="danger"
                @click="banCard(row)"
                >封禁该卡</el-button
              >
            </template>
          </Col>
        </el-table>
      </section>
    </template>
  </div>
</template>

<style scoped>
.key {
  font-weight: 600;
}
.ml {
  margin-left: 6px;
}
</style>
