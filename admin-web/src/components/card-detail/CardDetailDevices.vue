<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox, ElTableColumn } from 'element-plus'
import type {
  Card,
  CardDevice,
  RebindCardInput,
  RebindCardResult,
  UnbindDeviceInput,
  UnbindDeviceResult,
} from '@/types'
import { cardDevicesText, fmtTime, shortHwid } from '@/utils/format'
import { confirmAction } from '@/utils/dialogs'

/**
 * 卡密详情弹窗「详情」页的下半部分：已绑定设备表。
 * 传入 unbindDevice 才显示「解绑此设备」；传入 rebindCard 才显示「换绑」；操作成功后调 refresh 让弹窗刷新这张卡。
 */
const props = defineProps<{
  card: Card
  unbindDevice?: (body: UnbindDeviceInput) => Promise<UnbindDeviceResult>
  /** 换绑 */
  rebindCard?: (body: RebindCardInput) => Promise<RebindCardResult>
  /** 先用接口返回值局部更新，再按卡号重新获取完整数据（弹窗提供） */
  refresh: (cardKey: string, patch: Partial<Card>) => Promise<void>
}>()

const DevCol = ElTableColumn<CardDevice>
const devices = computed<CardDevice[]>(() => props.card.devices ?? [])

// ---------------------------------------------------------------- 解绑单台设备

const busyHwid = ref<string | null>(null)

async function onUnbindDevice(d: CardDevice): Promise<void> {
  const c = props.card
  if (!props.unbindDevice) return
  const ok = await confirmAction(
    `确定解绑设备 ${shortHwid(d.hwid, 16)}？该设备上的在线会话将失效，此操作不计入用户的解绑次数。`,
  )
  if (!ok) return
  busyHwid.value = d.hwid
  try {
    const r = await props.unbindDevice({ card_key: c.card_key, hwid: d.hwid })
    ElMessage.success(`已解绑，当前绑定 ${r.device_count} 台设备`)
    await props.refresh(c.card_key, {
      device_count: r.device_count,
      devices: (c.devices ?? []).filter((x) => x.hwid !== d.hwid),
    })
  } catch {
    /* http 层已提示 */
  } finally {
    busyHwid.value = null
  }
}

// ---------------------------------------------------------------- 换绑

const rebindingHwid = ref<string | null>(null)
const deviceBusy = computed(() => busyHwid.value !== null || rebindingHwid.value !== null)

async function onRebind(d: CardDevice): Promise<void> {
  const c = props.card
  if (!props.rebindCard) return
  let newHwid: string
  try {
    const { value } = await ElMessageBox.prompt(
      `将设备 ${shortHwid(d.hwid, 16)} 换绑为新的机器码（不计入用户的解绑次数）。`,
      '换绑设备',
      {
        inputPlaceholder: '输入新的机器码',
        inputValidator: (v: string) => {
          const t = (v ?? '').trim()
          if (t.length < 8) return '机器码至少 8 位'
          if (/\s/.test(t)) return '机器码不能包含空白字符'
          if (t === d.hwid) return '新机器码与原机器码相同'
          if ((c.devices ?? []).some((x) => x.hwid === t)) return '该机器码已绑定在此卡上'
          return true
        },
        confirmButtonText: '确定换绑',
        cancelButtonText: '取消',
        closeOnClickModal: false,
      },
    )
    newHwid = value.trim()
  } catch {
    return
  }
  rebindingHwid.value = d.hwid
  try {
    const r = await props.rebindCard({ card_key: c.card_key, old_hwid: d.hwid, new_hwid: newHwid })
    ElMessage.success('已换绑')
    const patch: Partial<Card> = Array.isArray(r?.devices)
      ? { devices: r.devices, device_count: r.devices.length }
      : { devices: (c.devices ?? []).map((x) => (x.hwid === d.hwid ? { ...x, hwid: newHwid } : x)) }
    await props.refresh(c.card_key, patch)
  } catch {
    /* http 层已提示 */
  } finally {
    rebindingHwid.value = null
  }
}
</script>

<template>
  <div class="dev-head">
    <span>已绑定设备</span>
    <el-tag size="small" type="info" effect="plain" round>{{ cardDevicesText(card) }}</el-tag>
  </div>
  <div class="sub-table">
    <el-table :data="devices" row-key="hwid" size="small" empty-text="尚未绑定设备">
      <DevCol label="机器码" min-width="180">
        <template #default="{ row }: { row: CardDevice }"
          ><span class="mono hwid">{{ row.hwid }}</span></template
        >
      </DevCol>
      <DevCol label="绑定时间" width="138">
        <template #default="{ row }: { row: CardDevice }"
          ><span class="num muted">{{ fmtTime(row.bound_at) }}</span></template
        >
      </DevCol>
      <DevCol label="最后登录" width="138">
        <template #default="{ row }: { row: CardDevice }"
          ><span class="num">{{ fmtTime(row.last_login_at) }}</span></template
        >
      </DevCol>
      <DevCol label="最后 IP" width="112">
        <template #default="{ row }: { row: CardDevice }"
          ><span class="num">{{ row.last_ip || '-' }}</span></template
        >
      </DevCol>
      <DevCol prop="login_count" label="登录" width="54" align="center" class-name="num" />
      <DevCol
        v-if="unbindDevice || rebindCard"
        label="操作"
        :width="unbindDevice && rebindCard ? 128 : 88"
        align="center"
      >
        <template #default="{ row }: { row: CardDevice }">
          <el-button
            v-if="rebindCard"
            size="small"
            link
            type="primary"
            :disabled="deviceBusy && rebindingHwid !== row.hwid"
            :loading="rebindingHwid === row.hwid"
            @click="onRebind(row)"
          >
            换绑
          </el-button>
          <el-button
            v-if="unbindDevice"
            size="small"
            link
            type="danger"
            :disabled="deviceBusy && busyHwid !== row.hwid"
            :loading="busyHwid === row.hwid"
            @click="onUnbindDevice(row)"
          >
            解绑此设备
          </el-button>
        </template>
      </DevCol>
    </el-table>
  </div>
</template>

<style scoped src="./sub-table.css"></style>
<style scoped>
.dev-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 16px 0 8px;
  font-weight: 600;
  font-size: 13.5px;
}
.hwid {
  word-break: break-all;
}
</style>
