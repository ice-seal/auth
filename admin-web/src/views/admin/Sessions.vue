<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage, ElTableColumn } from 'element-plus'
import { Download, Refresh, Search } from '@element-plus/icons-vue'
import CurrentAppTag from '@/components/CurrentAppTag.vue'
import PageHeader from '@/components/PageHeader.vue'
import FilterBar from '@/components/FilterBar.vue'
import { batchCards, kickSession, kickSessions, listSessions } from '@/api/admin'
import { saveBlob } from '@/api/http'
import { useAppScope } from '@/composables/useAppScope'
import { useAppsStore } from '@/stores/apps'
import { useAuthStore } from '@/stores/auth'
import { WRITE_ROLES } from '@/directives/role'
import type { OnlineSession } from '@/types'
import { fmtTime, shortHwid } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'
import { askBanUntil } from '@/utils/cardActions'
import { useIpGeo } from '@/composables/useIpGeo'

const geo = useIpGeo()

const appsStore = useAppsStore()
const auth = useAuthStore()
const canWrite = computed(() => auth.hasRole(WRITE_ROLES))
const Col = ElTableColumn<OnlineSession>

/** 匹配卡号 / 机器码 / IP */
const keyword = ref('')
const selected = ref<OnlineSession[]>([])
const list = ref<OnlineSession[]>([])
const loading = ref(false)
const now = ref(Date.now())
let timer: number | undefined

async function load(): Promise<void> {
  const app = appId.value
  loading.value = true
  try {
    const rows = await listSessions({ app_id: app || undefined, q: keyword.value.trim() || undefined })
    if (app !== appId.value) return // 请求途中切了应用：丢弃旧应用的结果
    list.value = rows
    now.value = Date.now()
    geo.want(list.value.map((s) => s.ip))
  } catch {
    /* http 层已提示 */
  } finally {
    if (app === appId.value) loading.value = false
  }
}
/** 只看侧边栏当前应用的会话；切换应用自动重新加载 */
const { appId } = useAppScope(load)

onMounted(() => {
  timer = window.setInterval(() => (now.value = Date.now()), 1000)
})
onBeforeUnmount(() => window.clearInterval(timer))

async function kick(s: OnlineSession): Promise<void> {
  const who = s.trial ? `机器码 ${s.hwid ?? ''} 的试用会话` : `卡密 ${s.cardKey ?? ''} 的会话`
  if (!(await confirmAction(`将${who}踢下线？`, { danger: true }))) return
  try {
    await kickSession(s.id)
    ElMessage.success('已标记踢出，下次心跳生效')
    load()
  } catch {
    /* http 层已提示 */
  }
}

/** 导出当前列表为 CSV */
function exportCsv(): void {
  // 机器码 / 版本号由客户端上报：以 = + - @ 或制表符 / 回车开头的单元格前面加单引号，Excel 不会当公式执行
  const esc = (v: unknown) => {
    const t = String(v ?? '')
    return `"${(/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""')}"`
  }
  const head = ['卡密', '应用', '版本', 'IP', '归属地', '机器码', '登录时间', '最后心跳']
  const rows = list.value.map((s) =>
    [
      s.trial ? '试用' : s.cardKey,
      appsStore.nameOf(s.appId),
      s.version,
      s.ip,
      geo.geoOf(s.ip),
      s.hwid,
      fmtTime(s.createdAt),
      fmtTime(s.lastSeen),
    ]
      .map(esc)
      .join(','),
  )
  const blob = new Blob(['﻿' + [head.map(esc).join(','), ...rows].join('\r\n')], { type: 'text/csv;charset=utf-8' })
  saveBlob(blob, `online-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`)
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

/** 封禁该会话的卡密（封禁后立即下线） */
async function banCard(s: OnlineSession): Promise<void> {
  if (!s.cardKey) return
  const params = await askBanUntil(1, { allowFreeze: canWrite.value }) // 只读角色没有冻结权限
  if (!params) return
  try {
    await batchCards({ keys: [s.cardKey], action: 'ban', ...params })
    ElMessage.success('已封禁')
    load()
  } catch {
    /* http 层已提示 */
  }
}

/** 心跳距今秒数 → 文案与色调 */
function ago(s: OnlineSession): { text: string; stale: boolean } {
  const sec = Math.max(0, Math.floor((now.value - s.lastSeen) / 1000))
  return { text: `${sec} 秒前`, stale: sec > 90 }
}
</script>

<template>
  <div>
    <PageHeader title="在线用户" description="当前应用里心跳保活中的会话；踢下线在下一次心跳生效，封禁该卡会立即下线。">
      <template #title-extra>
        <CurrentAppTag />
        <el-tag type="success" round effect="light"><i class="dot" />{{ list.length }} 在线</el-tag>
      </template>
      <template #actions>
        <el-button :icon="Download" :disabled="!list.length" @click="exportCsv">导出 CSV</el-button>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      </template>
    </PageHeader>

    <FilterBar>
      <el-form-item label="关键词">
        <el-input
          v-model="keyword"
          placeholder="卡号 / 机器码 / IP"
          clearable
          style="width: 260px"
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
        <template v-if="canWrite">
          <el-tag :type="selected.length ? 'primary' : 'info'" size="small" effect="light" round
            >已选 {{ selected.length }} 项</el-tag
          >
          <el-button size="small" type="danger" plain :disabled="!selected.length" @click="kickSelected">
            批量踢下线{{ selected.length ? `（${selected.length}）` : '' }}
          </el-button>
        </template>
        <span class="spacer"
          >共 <b class="num">{{ list.length }}</b> 个在线会话</span
        >
      </div>
      <el-table
        v-loading="loading"
        :data="list"
        row-key="id"
        empty-text="当前没有在线用户"
        @selection-change="(rows: OnlineSession[]) => (selected = rows)"
      >
        <Col v-if="canWrite" type="selection" width="42" />
        <Col label="卡密" min-width="150">
          <template #default="{ row }: { row: OnlineSession }">
            <el-tag v-if="row.trial" type="warning" size="small" effect="plain">试用</el-tag>
            <span v-else class="mono key">{{ row.cardKey }}</span>
          </template>
        </Col>
        <Col label="应用" min-width="82">
          <template #default="{ row }: { row: OnlineSession }">{{ appsStore.nameOf(row.appId) }}</template>
        </Col>
        <Col label="版本" width="64">
          <template #default="{ row }: { row: OnlineSession }"
            ><span class="num">{{ row.version || '-' }}</span></template
          >
        </Col>
        <Col label="IP" min-width="124">
          <template #default="{ row }: { row: OnlineSession }">
            <div class="num">{{ row.ip }}</div>
            <div v-if="geo.enabled.value && geo.geoOf(row.ip)" class="muted small">{{ geo.geoOf(row.ip) }}</div>
          </template>
        </Col>
        <Col label="机器码" min-width="104">
          <template #default="{ row }: { row: OnlineSession }"
            ><span class="mono" :title="row.hwid ?? ''">{{ shortHwid(row.hwid) }}</span></template
          >
        </Col>
        <Col label="登录时间" min-width="132">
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
        <Col v-if="canWrite" label="操作" width="128" fixed="right">
          <template #default="{ row }: { row: OnlineSession }">
            <el-button size="small" link type="danger" @click="kick(row)">踢下线</el-button>
            <el-button v-if="!row.trial && row.cardKey" size="small" link type="danger" @click="banCard(row)"
              >封禁该卡</el-button
            >
          </template>
        </Col>
      </el-table>
    </section>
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
