<script setup lang="ts">
/**
 * 防破解。对应 docs/防破解接入指南.md：
 *   程序指纹 —— 让改过的程序登录不了
 *   风险卡密 —— 让可疑的卡自己浮出来（只看服务端日志，不依赖客户端诚实）
 */
import { LIMITS } from '@limits'
import { computed, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElTableColumn } from 'element-plus'
import { CopyDocument, Cpu, Lock, Plus, Refresh, Tickets, UploadFilled } from '@element-plus/icons-vue'
import CurrentAppTag from '@/components/CurrentAppTag.vue'
import PageHeader from '@/components/PageHeader.vue'
import { addFingerprint, deleteFingerprint, listFingerprints, listRisk, setIntegrityMode } from '@/api/admin'
import { useAppsStore } from '@/stores/apps'
import { useAuthStore } from '@/stores/auth'
import { useAppScope } from '@/composables/useAppScope'
import { WRITE_ROLES } from '@/directives/role'
import type { Fingerprint, IntegrityMode, RiskCard } from '@/types'
import { fmtTime } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'
import { copyText } from '@/utils/clipboard'

const router = useRouter()
const appsStore = useAppsStore()
const auth = useAuthStore()
const canWrite = computed(() => auth.hasRole(WRITE_ROLES))
const FpCol = ElTableColumn<Fingerprint>
const RiskCol = ElTableColumn<RiskCard>

const hasCrypto = typeof globalThis.crypto?.subtle?.digest === 'function'
const hex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')

// ---------------------------------------------------------------- 加载

const fingerprints = ref<Fingerprint[]>([])
const risk = ref<RiskCard[]>([])
const riskHours = ref(24)
const loading = ref(false)
const riskLoading = ref(false)

async function loadRisk(): Promise<void> {
  const app = appId.value
  if (!app) return
  riskLoading.value = true
  try {
    const r = await listRisk({ app_id: app, hours: riskHours.value })
    if (app === appId.value) risk.value = r.items
  } catch {
    if (app === appId.value) risk.value = []
  } finally {
    if (app === appId.value) riskLoading.value = false
  }
}
async function load(): Promise<void> {
  const app = appId.value
  if (!app) {
    fingerprints.value = []
    risk.value = []
    return
  }
  loading.value = true
  try {
    const rows = await listFingerprints(app)
    if (app !== appId.value) return
    fingerprints.value = rows
  } catch {
    if (app === appId.value) fingerprints.value = []
  } finally {
    if (app === appId.value) loading.value = false
  }
  void loadRisk()
}
const { appId } = useAppScope(load)
const app = computed(() => appsStore.apps.find((a) => a.app_id === appId.value))

// ---------------------------------------------------------------- 程序指纹

const MODES: { value: IntegrityMode; label: string; badge?: string; desc: string }[] = [
  { value: 'off', label: '不校验', desc: '登录时不看程序指纹。' },
  {
    value: 'log',
    label: '只记录',
    badge: '推荐先用',
    desc: '指纹对不上照样能登录，但记一条日志、列进下面的风险卡密。刚上线时先用这一档观察。',
  },
  {
    value: 'enforce',
    label: '拒绝登录',
    desc: '指纹对不上的程序登录不了（错误码 1027）。所有在用的版本都登记了指纹之后再开。',
  },
]
const mode = computed<IntegrityMode>(() => app.value?.integrity_mode ?? 'off')
const modeSaving = ref(false)
async function changeMode(next: IntegrityMode): Promise<void> {
  if (!canWrite.value || !appId.value || next === mode.value || modeSaving.value) return
  if (
    next === 'enforce' &&
    !(await confirmAction(
      `开启后，没有上报指纹或指纹不在列表里的客户端都登录不了「${app.value?.name ?? appId.value}」。已发布的各个版本都登记指纹了吗？`,
    ))
  )
    return
  modeSaving.value = true
  try {
    await setIntegrityMode(appId.value, next)
    await appsStore.load(true)
    ElMessage.success('已保存')
  } catch {
    /* http 层已提示 */
  } finally {
    modeSaving.value = false
  }
}

const fpDialog = ref(false)
const fpSaving = ref(false)
const fpInput = ref<HTMLInputElement>()
const fpForm = reactive({ sha256: '', version: '', remark: '', fileName: '' })
function openFp(): void {
  Object.assign(fpForm, { sha256: '', version: app.value?.latest_version ?? '', remark: '', fileName: '' })
  fpDialog.value = true
}
async function onFpFile(e: Event): Promise<void> {
  const f = (e.target as HTMLInputElement).files?.[0]
  if (!f) return
  fpForm.fileName = f.name
  fpForm.sha256 = hex(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))
  if (!fpForm.remark) fpForm.remark = f.name
}
async function saveFp(): Promise<void> {
  if (!appId.value || fpSaving.value) return
  const sha = fpForm.sha256.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(sha)) {
    ElMessage.warning('指纹是 64 位十六进制的 SHA-256')
    return
  }
  fpSaving.value = true
  try {
    await addFingerprint(appId.value, { sha256: sha, version: fpForm.version.trim(), remark: fpForm.remark.trim() })
    fpDialog.value = false
    ElMessage.success('已登记')
    await load()
  } catch {
    /* http 层已提示 */
  } finally {
    fpSaving.value = false
  }
}
async function removeFp(row: Fingerprint): Promise<void> {
  if (!appId.value) return
  if (
    !(await confirmAction(
      `删除指纹 ${row.sha256.slice(0, 12)}…（${row.remark || row.version || '无备注'}）？开着「拒绝登录」时，这个版本的程序会立刻登录不了。`,
    ))
  )
    return
  try {
    await deleteFingerprint(appId.value, row.id)
    await load()
  } catch {
    /* http 层已提示 */
  }
}

// ---------------------------------------------------------------- 风险卡密

const HOUR_OPTIONS = [
  { value: 24, label: '最近 24 小时' },
  { value: 72, label: '最近 3 天' },
  { value: 168, label: '最近 7 天' },
]
function seeLogs(row: RiskCard): void {
  void router.push({ path: '/admin/logs', query: { card_key: row.card_key } })
}
</script>

<template>
  <div class="protection">
    <PageHeader title="防破解">
      <template #description>
        让<b>改过的程序登录不了</b>（程序指纹），让<b>可疑的卡自己浮出来</b>（风险卡密）。
        但最管用的不是这两项，而是第一张卡片里说的那件事。客户端怎么接见仓库里的 <code>docs/防破解接入指南.md</code>。
      </template>
      <template #title-extra><CurrentAppTag /></template>
      <template #actions>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      </template>
    </PageHeader>

    <el-empty v-if="!appId && !appsStore.loading" description="还没有应用，先到「应用管理」创建一个" />
    <template v-else>
      <!-- 先做这件事：双列结构化指引卡 -->
      <el-card shadow="never" class="block">
        <template #header>
          <div class="card-head">
            <span class="card-title"
              ><el-icon class="head-icon"><Lock /></el-icon>先做这件事：让程序离开服务器就缺东西</span
            >
            <span class="muted small">最管用的一条，不需要在这一页操作</span>
          </div>
        </template>
        <p class="lead">
          程序里如果只写「登录成功就放行」，改一条指令就绕过去了，下面两项也救不回来。让程序干活时必须用到服务端给的东西：
        </p>
        <div class="guide-grid">
          <div class="guide-box">
            <div class="guide-title">
              <el-icon><Tickets /></el-icon>核心数据放远程变量
            </div>
            <p class="guide-desc">参数表、规则、配置等登录成功后才下发，在后台改了立刻生效，不用重新发版。</p>
            <el-button link type="primary" class="guide-link" @click="router.push('/admin/vars')"
              >去「远程变量」 →</el-button
            >
          </div>
          <div class="guide-box">
            <div class="guide-title">
              <el-icon><Cpu /></el-icon>核心算法放云函数
            </div>
            <p class="guide-desc">程序只发参数、收结果，这段代码永远不在用户的机器上，改客户端也跳不过。</p>
            <el-button link type="primary" class="guide-link" @click="router.push('/admin/functions')"
              >去「云函数」 →</el-button
            >
          </div>
        </div>
      </el-card>

      <!-- 程序指纹 -->
      <el-card shadow="never" class="block">
        <template #header>
          <div class="card-head">
            <div class="card-head-left">
              <span class="card-title"
                ><el-icon class="head-icon"><Lock /></el-icon>程序指纹</span
              >
              <span class="muted small">校验客户端主程序 SHA-256，让改过的程序登录不了</span>
            </div>
            <el-button v-role="WRITE_ROLES" type="primary" size="small" :icon="Plus" @click="openFp"
              >登记指纹</el-button
            >
          </div>
        </template>
        <p class="lead">
          客户端登录时上报自己这个文件的 SHA-256，服务端对照下面登记的指纹。有人改了程序再发出去，指纹就对不上。 C++ SDK
          默认就会上报。
        </p>

        <div class="mode-grid" role="radiogroup" aria-label="程序指纹校验模式">
          <button
            v-for="m in MODES"
            :key="m.value"
            type="button"
            role="radio"
            :aria-checked="mode === m.value"
            :disabled="!canWrite || modeSaving"
            class="mode-card"
            :class="{ active: mode === m.value }"
            @click="changeMode(m.value)"
          >
            <div class="mode-top">
              <span class="radio-dot" aria-hidden="true" />
              <span class="mode-label">{{ m.label }}</span>
              <el-tag v-if="m.badge" type="primary" size="small" effect="light">{{ m.badge }}</el-tag>
            </div>
            <div class="mode-desc">{{ m.desc }}</div>
          </button>
        </div>

        <el-alert
          v-if="mode !== 'off' && !loading && fingerprints.length === 0"
          type="warning"
          :closable="false"
          show-icon
          class="gap"
          title="还没有登记任何指纹，校验不会生效（没登记就拦的话，所有人都登录不了）。"
        />

        <div class="table-head">
          <span class="sub-title"
            >已登记的指纹
            <span class="muted small">每发布一个版本登记一次；旧版本不想让它再用，删掉它的指纹</span></span
          >
        </div>
        <el-table v-loading="loading" :data="fingerprints" empty-text="还没有登记指纹" size="small">
          <FpCol prop="version" label="版本" width="110">
            <template #default="{ row }: { row: Fingerprint }">
              <el-tag v-if="row.version" size="small" effect="light" type="primary" class="mono">{{
                row.version
              }}</el-tag>
              <span v-else class="muted">-</span>
            </template>
          </FpCol>
          <FpCol label="SHA-256 指纹" min-width="320">
            <template #default="{ row }: { row: Fingerprint }">
              <div class="sha-cell">
                <span class="mono small">{{ row.sha256 }}</span>
                <button type="button" class="copy-mini" aria-label="复制指纹" @click="copyText(row.sha256)">
                  <el-icon :size="13"><CopyDocument /></el-icon>
                </button>
              </div>
            </template>
          </FpCol>
          <FpCol prop="remark" label="备注" min-width="140" show-overflow-tooltip />
          <FpCol label="登记时间" width="160">
            <template #default="{ row }: { row: Fingerprint }"
              ><span class="num muted">{{ fmtTime(row.created_at) }}</span></template
            >
          </FpCol>
          <FpCol v-if="canWrite" label="操作" width="80" fixed="right">
            <template #default="{ row }: { row: Fingerprint }">
              <el-button size="small" link type="danger" @click="removeFp(row)">删除</el-button>
            </template>
          </FpCol>
        </el-table>
        <div class="hint">
          指纹是客户端自己报的，有能力的人可以连它一起伪造。它挡的是「改几个字节就发出去」的破解，并且让每一次不对劲都留下记录；要更硬，给程序加一层商业壳。
        </div>
      </el-card>

      <!-- 风险卡密 -->
      <el-card shadow="never" class="block">
        <template #header>
          <div class="card-head">
            <div class="card-head-left">
              <span class="card-title">
                <el-icon class="head-icon"><Lock /></el-icon>风险卡密
                <el-tag v-if="risk.length" type="danger" size="small" effect="light" class="risk-count"
                  >{{ risk.length }} 条待核查</el-tag
                >
              </span>
              <span class="muted small">仅基于服务端日志自动汇总可疑行为</span>
            </div>
            <el-select v-model="riskHours" size="small" class="hours" @change="loadRisk">
              <el-option v-for="o in HOUR_OPTIONS" :key="o.value" :value="o.value" :label="o.label" />
            </el-select>
          </div>
        </template>
        <p class="lead">
          只看服务端自己记的日志，不依赖客户端上报：短时间内很多 IP
          登录（一张卡多人分着用）、反复顶号、反复撞「设备数已满」、频繁解绑、指纹不符、客户端上报过异常。
          <b>只列出来，不自动封</b>——网吧、公司出口、正常换机都会长得像，封不封由你看了日志再定。
        </p>
        <el-table v-loading="riskLoading" :data="risk" empty-text="这段时间里没有可疑的卡" size="small">
          <RiskCol label="卡密" min-width="220">
            <template #default="{ row }: { row: RiskCard }"
              ><span class="mono">{{ row.card_key }}</span></template
            >
          </RiskCol>
          <RiskCol label="可疑原因" min-width="320">
            <template #default="{ row }: { row: RiskCard }">
              <el-tag
                v-for="r in row.reasons"
                :key="r"
                :type="/指纹|上报/.test(r) ? 'danger' : 'warning'"
                size="small"
                class="reason"
              >
                <i class="dot" />{{ r }}
              </el-tag>
            </template>
          </RiskCol>
          <RiskCol label="登录" width="80" align="right">
            <template #default="{ row }: { row: RiskCard }"
              ><span class="num">{{ row.logins }}</span></template
            >
          </RiskCol>
          <RiskCol label="最近一次" width="160">
            <template #default="{ row }: { row: RiskCard }"
              ><span class="num muted">{{ fmtTime(row.last_at) }}</span></template
            >
          </RiskCol>
          <RiskCol label="操作" width="90" fixed="right">
            <template #default="{ row }: { row: RiskCard }">
              <el-button size="small" link type="primary" @click="seeLogs(row)">看日志 →</el-button>
            </template>
          </RiskCol>
        </el-table>
      </el-card>
    </template>

    <el-dialog v-model="fpDialog" title="登记程序指纹" width="560px" :close-on-click-modal="false">
      <el-form label-width="84px" @submit.prevent>
        <el-form-item v-if="hasCrypto" label="程序文件">
          <input ref="fpInput" type="file" class="sr-only" @change="onFpFile" />
          <el-button :icon="UploadFilled" @click="fpInput?.click()">{{
            fpForm.fileName || '选择发布的程序文件'
          }}</el-button>
          <div class="hint">选中要发布的那个 exe，指纹在浏览器里算出来，文件不会上传。</div>
        </el-form-item>
        <el-form-item label="SHA-256">
          <el-input v-model="fpForm.sha256" type="textarea" :rows="2" placeholder="64 位十六进制" class="mono" />
          <div v-if="!hasCrypto" class="hint">
            当前页面不是 HTTPS，浏览器算不了指纹。在 Windows 上执行
            <code>certutil -hashfile 程序.exe SHA256</code>，把结果贴进来。
          </div>
        </el-form-item>
        <el-form-item label="版本"
          ><el-input v-model="fpForm.version" maxlength="32" placeholder="如 1.2.0" style="width: 160px"
        /></el-form-item>
        <el-form-item label="备注"
          ><el-input v-model="fpForm.remark" :maxlength="LIMITS.remarkMax" placeholder="如：正式版 / 测试版"
        /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="fpDialog = false">取消</el-button>
        <el-button type="primary" :loading="fpSaving" @click="saveFp">登记</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.block {
  margin-bottom: 20px;
}
.block:last-of-type {
  margin-bottom: 0;
}
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.card-head-left {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}
.card-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-weight: 600;
}
.card-head .muted {
  font-weight: 400;
}
.head-icon {
  color: var(--el-color-primary);
}
.risk-count {
  margin-left: 4px;
}
.lead {
  margin: 0 0 16px;
  line-height: 1.75;
  color: var(--el-text-color-regular);
  font-size: 13.5px;
}
.guide-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.guide-box {
  padding: 18px 20px;
  border-radius: 10px;
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease;
}
.guide-box:hover {
  border-color: var(--as-border-strong);
  background: var(--as-bg-card);
}
.guide-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--as-font-display);
  font-weight: 600;
  font-size: 14.5px;
  color: var(--el-text-color-primary);
}
.guide-title .el-icon {
  color: var(--el-color-primary);
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--el-color-primary-light-9);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.guide-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.65;
  color: var(--el-text-color-secondary);
  flex: 1;
}
.guide-link {
  align-self: flex-start;
  padding: 0;
  margin-top: 2px;
  font-weight: 600;
}

.mode-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
  align-items: stretch;
}
.mode-card {
  display: flex;
  flex-direction: column;
  text-align: left;
  padding: 16px 18px;
  border-radius: 10px;
  border: 1px solid var(--as-border);
  background: var(--as-bg-subtle);
  cursor: pointer;
  font: inherit;
  color: inherit;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    box-shadow 0.15s ease;
}
.mode-card:hover:not(:disabled) {
  border-color: var(--as-border-strong);
  background: var(--as-bg-card);
}
.mode-card.active {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  box-shadow: 0 0 0 1px var(--el-color-primary) inset;
}
.mode-card:disabled {
  cursor: not-allowed;
  opacity: 0.72;
}
.mode-top {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.radio-dot {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  border: 1.5px solid var(--as-border-strong);
  background: var(--as-bg-card);
  position: relative;
  flex: none;
}
.mode-card.active .radio-dot {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary);
}
.mode-card.active .radio-dot::after {
  content: '';
  position: absolute;
  inset: 3.5px;
  border-radius: 50%;
  background: #ffffff;
}
.mode-label {
  font-weight: 600;
  font-size: 14px;
  color: var(--el-text-color-primary);
}
.mode-desc {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--el-text-color-secondary);
}

.gap {
  margin-top: 14px;
}
.table-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin: 20px 0 12px;
}
.sub-title {
  font-weight: 600;
  font-size: 13.5px;
}
.sub-title .muted {
  font-weight: 400;
  margin-left: 8px;
}
.sha-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.copy-mini {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--el-text-color-placeholder);
  cursor: pointer;
}
.copy-mini:hover {
  background: var(--as-bg-subtle);
  color: var(--el-text-color-primary);
}
.hours {
  width: 144px;
  flex: none;
}
.reason {
  margin: 2px 6px 2px 0;
}
.reason .dot {
  width: 6px;
  height: 6px;
  margin-right: 5px;
}
code {
  font-size: 12px;
}
@media (max-width: 900px) {
  .guide-grid,
  .mode-grid {
    grid-template-columns: 1fr;
  }
}
</style>
