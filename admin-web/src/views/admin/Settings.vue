<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { CircleCheckFilled, CopyDocument, InfoFilled, WarningFilled } from '@element-plus/icons-vue'
import PageHeader from '@/components/PageHeader.vue'
import PasswordForm from '@/components/PasswordForm.vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { changePassword, createStandbySignKey, getServerInfo, promoteSignKey } from '@/api/admin'
import { useAuthStore } from '@/stores/auth'
import { SUPER_ROLES } from '@/directives/role'
import type { PasswordChangeInput, ServerInfo } from '@/types'
import { fmtDuration } from '@/utils/format'
import { copyText } from '@/utils/clipboard'

const info = ref<ServerInfo | null>(null)
const loading = ref(false)
const auth = useAuthStore()
/** 安全检查结果服务端只给超级管理员；其他角色拿到的恒为空列表，不能当成「通过」显示 */
const isSuper = computed(() => auth.hasRole(SUPER_ROLES))
/** 改密后旧 token 失效，换用接口返回的新 token，当前会话不掉线 */
async function submitPassword(body: PasswordChangeInput): Promise<void> {
  const r = await changePassword(body)
  if (r?.token) auth.setAdmin({ ...auth.admin, token: r.token })
}

// ---------------------------------------------------------------- 签名密钥轮换（仅超级管理员）

const keyBusy = ref(false)

/** 生成备用密钥：只是多放一把，不影响已发布的客户端 */
async function makeStandby(): Promise<void> {
  if (!info.value || keyBusy.value) return
  keyBusy.value = true
  try {
    const r = await createStandbySignKey()
    info.value = { ...info.value, ...r }
    ElMessage.success('已生成备用密钥')
  } catch {
    /* http 层已提示 */
  } finally {
    keyBusy.value = false
  }
}

/** 备用密钥转正：撤不回来，所以讲清后果，并要求再输一次登录密码 */
async function promote(): Promise<void> {
  if (!info.value?.sign_pub_next || keyBusy.value) return
  let password: string
  try {
    const { value } = await ElMessageBox.prompt(
      '转正后，服务端改用备用密钥签名，立刻生效：只内置了当前公钥的客户端全部无法握手（登录不了），内置了两把公钥的不受影响；已经在线的用户不掉线，但重新登录时同样受影响。' +
        '这一步撤不回来。只在当前私钥泄露或丢失、并且内置了两把公钥的客户端版本已经铺开之后才做。输入你的登录密码确认：',
      '备用密钥转正',
      {
        type: 'error',
        inputType: 'password',
        inputPlaceholder: '当前账号的登录密码',
        inputValidator: (v) => !!v || '请输入密码',
        confirmButtonText: '转正',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
      },
    )
    password = value
  } catch {
    return
  }
  keyBusy.value = true
  try {
    const r = await promoteSignKey(password)
    info.value = { ...info.value, sign_pub: r.sign_pub, sign_pub_next: r.sign_pub_next }
    await ElMessageBox.alert(
      `备用密钥已转正，上面显示的就是新的当前公钥。原来的私钥另存在数据目录的 ${r.retired}：它如果已经泄露，请到服务器上把这个文件删掉。接下来再生成一把新的备用密钥，随下一个客户端版本发出去。`,
      '已转正',
      { type: 'success', confirmButtonText: '知道了' },
    ).catch(() => undefined)
  } catch {
    /* http 层已提示 */
  } finally {
    keyBusy.value = false
  }
}

onMounted(async () => {
  loading.value = true
  try {
    info.value = await getServerInfo()
  } catch {
    /* http 层已提示 */
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div>
    <PageHeader title="系统设置" description="服务端信息与安全检查、签名公钥，以及修改自己的登录密码。" />

    <div class="settings-grid">
      <div class="col-main">
        <section v-if="info && !isSuper" class="panel check neutral">
          <el-icon :size="22" class="check-icon"><InfoFilled /></el-icon>
          <div>
            <div class="check-title">安全检查结果仅超级管理员可见</div>
            <div class="muted small">默认密码、验证码、反代信任等检查项由超级管理员在本页查看和处理。</div>
          </div>
        </section>
        <section v-else-if="info" class="panel check" :class="info.warnings?.length ? 'warn' : 'ok'">
          <el-icon :size="22" class="check-icon"
            ><WarningFilled v-if="info.warnings?.length" /><CircleCheckFilled v-else
          /></el-icon>
          <div>
            <div class="check-title">
              {{ info.warnings?.length ? `安全检查：${info.warnings.length} 项待处理` : '安全检查通过' }}
            </div>
            <ul v-if="info.warnings?.length" class="warn-list">
              <li v-for="w in info.warnings" :key="w">{{ w }}</li>
            </ul>
            <div v-else class="muted small">已修改默认密码，登录验证码已启用。</div>
          </div>
        </section>

        <el-card v-loading="loading" shadow="never">
          <template #header>
            <div class="card-head">
              <span>服务端签名公钥</span>
              <span class="muted small">硬编码到客户端 SDK，支持双公钥无感轮换</span>
            </div>
          </template>
          <template v-if="info">
            <div class="key-block">
              <div class="key-block-head">
                <div>
                  <span class="key-block-title">当前生效公钥</span>
                  <el-tag size="small" type="success" effect="light" class="key-tag">主公钥</el-tag>
                </div>
                <el-button size="small" :icon="CopyDocument" @click="copyText(info.sign_pub)">复制公钥</el-button>
              </div>
              <el-input :model-value="info.sign_pub" type="textarea" :rows="3" readonly class="keys-box" />
            </div>

            <div class="key-block">
              <div class="key-block-head">
                <div>
                  <span class="key-block-title">备用公钥</span>
                  <el-tag v-if="info.sign_pub_next" size="small" type="primary" effect="light" class="key-tag"
                    >已就绪</el-tag
                  >
                  <el-tag v-else size="small" type="info" effect="light" class="key-tag">未生成</el-tag>
                </div>
                <div class="toolbar">
                  <template v-if="info.sign_pub_next">
                    <el-button size="small" :icon="CopyDocument" @click="copyText(info.sign_pub_next)"
                      >复制备用公钥</el-button
                    >
                    <el-button v-if="isSuper" size="small" type="danger" plain :loading="keyBusy" @click="promote"
                      >备用密钥转正…</el-button
                    >
                  </template>
                  <el-button
                    v-else-if="isSuper"
                    size="small"
                    type="primary"
                    plain
                    :loading="keyBusy"
                    @click="makeStandby"
                    >生成备用密钥</el-button
                  >
                </div>
              </div>
              <template v-if="info.sign_pub_next">
                <el-input :model-value="info.sign_pub_next" type="textarea" :rows="3" readonly class="keys-box" />
                <div class="muted small key-note">
                  备用私钥在服务器数据目录的
                  <code>server_sign_key.next.pem</code
                  >，请另存一份到这台服务器以外：两把私钥放在同一个目录，目录丢了或泄露了就是一起没的。「转正」只在当前私钥泄露或丢失时用。
                </div>
              </template>
              <div v-else class="muted small key-note">
                和主公钥一起内置到客户端，换钥时不用重新发版。只内置一把公钥时，私钥丢了或泄露了，所有客户端都得重新发版。
                <template v-if="!isSuper">备用密钥由超级管理员在本页生成。</template>
              </div>
            </div>
          </template>
        </el-card>

        <el-card shadow="never" header="修改我的密码">
          <PasswordForm :submit="submitPassword" />
        </el-card>
      </div>

      <div class="col-side">
        <el-card v-if="info" shadow="never" header="服务端">
          <dl class="kv">
            <div>
              <dt>版本</dt>
              <dd class="num">v{{ info.version }}</dd>
            </div>
            <div>
              <dt>数据库结构</dt>
              <dd class="num">第 {{ info.schema_version }} 版</dd>
            </div>
            <div>
              <dt>Node</dt>
              <dd class="num">{{ info.node }}</dd>
            </div>
            <div>
              <dt>已运行</dt>
              <dd>{{ fmtDuration(info.uptime_seconds) }}</dd>
            </div>
            <div>
              <dt>IP 归属地</dt>
              <dd>
                <el-tag size="small" :type="info.ip_geo ? 'success' : 'info'" effect="plain">{{
                  info.ip_geo ? '已开启' : '未开启'
                }}</el-tag>
              </dd>
            </div>
          </dl>
        </el-card>
        <el-card shadow="never" header="当前账号">
          <dl class="kv">
            <div>
              <dt>用户名</dt>
              <dd>{{ auth.admin.username }}</dd>
            </div>
            <div>
              <dt>角色</dt>
              <dd>{{ auth.admin.role || '-' }}</dd>
            </div>
          </dl>
        </el-card>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 20px;
  align-items: start;
}
.col-main,
.col-side {
  display: grid;
  gap: 20px;
}
.check {
  display: flex;
  gap: 14px;
  align-items: flex-start;
  padding: 18px 22px;
}
.check.ok {
  border-color: var(--el-color-success-light-7);
  background: var(--el-color-success-light-9);
}
.check.warn {
  border-color: var(--el-color-warning-light-7);
  background: var(--el-color-warning-light-9);
}
.check.neutral .check-icon {
  color: var(--el-text-color-secondary);
}
.check.ok .check-icon {
  color: var(--el-color-success);
}
.check.warn .check-icon {
  color: var(--el-color-warning);
}
.check-title {
  font-family: var(--as-font-display);
  font-weight: 600;
  font-size: 14.5px;
  margin-bottom: 3px;
}
.warn-list {
  margin: 6px 0 0;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.75;
}
.card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.key-block {
  padding: 16px;
  border-radius: 10px;
  background: var(--as-bg-subtle);
  border: 1px solid var(--as-border-subtle);
}
.key-block + .key-block {
  margin-top: 14px;
}
.key-block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.key-block-title {
  font-weight: 600;
  font-size: 13.5px;
  color: var(--el-text-color-primary);
}
.key-tag {
  margin-left: 8px;
}
.key-note {
  margin-top: 10px;
  line-height: 1.7;
}
.kv {
  margin: 0;
  display: grid;
  gap: 0;
}
.kv > div {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--as-border-subtle);
}
.kv > div:first-child {
  padding-top: 0;
}
.kv > div:last-child {
  padding-bottom: 0;
  border-bottom: none;
}
.kv dt {
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
.kv dd {
  margin: 0;
  font-weight: 600;
  text-align: right;
  color: var(--el-text-color-primary);
}
@media (max-width: 960px) {
  .settings-grid {
    grid-template-columns: 1fr;
  }
}
</style>
