import { LIMITS } from '@limits'
import { h } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import BanUntilForm from '@/components/BanUntilForm.vue'
import type { BanUntilValue } from '@/components/types'
import type { AdminCardAction } from '@/types'
import { fmtTime } from './format'

const CARD_ACTION_NAME: Record<AdminCardAction, string> = {
  ban: '封禁',
  unban: '解封',
  unbind: '解绑全部设备',
  set_devices: '设置设备数',
  add_time: '增减时长',
  set_note: '设置备注',
  reset: '重置为未使用',
  delete: '删除',
  freeze: '冻结',
  unfreeze: '解冻',
  add_unbinds: '增减解绑次数',
  add_points: '增减点数',
}

/** 冻结 / 解冻确认框中的说明 */
const ACTION_HINT: Partial<Record<AdminCardAction, string>> = {
  freeze: '冻结后卡密立即下线、无法登录，计时停止（记录当前剩余时长）。',
  unfreeze: '解冻后恢复冻结时的剩余时长并继续计时；若所属应用仍处于冻结中，卡密将在应用解冻时一并恢复。',
  reset:
    '卡密回到未激活、解绑全部设备、在线的被踢下线；计点卡的点数恢复到总点数，客户端写入的卡密数据清空（后台锁定的保留）。',
}

export interface CardActionParams {
  hours?: number
  /** set_note 的备注；ban / unban 时为封禁 / 解封原因（可选） */
  note?: string
  max_devices?: number
  /** add_unbinds 的增减量（非 0） */
  unbinds?: number
  /** add_points 的增减量（非 0） */
  points?: number
  /** ban 时封禁同时冻结，解封自动解冻（解封补时间） */
  freeze?: boolean
  /** ban 的到期时间（不传 = 永久） */
  ban_until?: number
}

/**
 * 封禁前选择「永久 / 期限」。返回 {}（永久）或 { ban_until }，填了原因时带 note；取消返回 null。
 */
export async function askBanUntil(
  count: number,
  opts: { allowFreeze?: boolean } = {},
): Promise<CardActionParams | null> {
  let until: number | null | undefined = null
  let note = ''
  let freeze = false
  try {
    await ElMessageBox.confirm(
      () =>
        h(BanUntilForm, {
          message: `确定封禁 ${count} 张卡密？封禁后卡密立即下线、无法登录。`,
          // 代理端没有「冻结」能力时不给「解封补时间」（服务端会因此拒绝整次封禁）
          allowFreeze: opts.allowFreeze !== false,
          onChange: (v: BanUntilValue) => {
            until = v.until
            note = v.note
            freeze = v.freeze
          },
        }),
      `封禁（${count} 张）`,
      {
        type: 'warning',
        confirmButtonText: '确定封禁',
        cancelButtonText: '取消',
        closeOnClickModal: false,
        beforeClose: (action, _instance, done) => {
          if (action === 'confirm') {
            if (until === undefined) {
              ElMessage.warning('请选择封禁到期时间')
              return
            }
            if (until !== null && until <= Date.now()) {
              ElMessage.warning(`到期时间 ${fmtTime(until)} 已过，请重新选择`)
              return
            }
          }
          done()
        },
      },
    )
  } catch {
    return null
  }
  const params: CardActionParams = until === null || until === undefined ? {} : { ban_until: until }
  if (note) params.note = note
  if (freeze) params.freeze = true
  return params
}

/** 解封确认，可填解封备注；返回 {} 或 { note }，取消返回 null */
async function askUnban(count: number): Promise<CardActionParams | null> {
  try {
    const { value } = await ElMessageBox.prompt(`确定解封 ${count} 张卡密？`, `解封（${count} 张）`, {
      type: 'warning',
      inputValue: '',
      inputPlaceholder: '解封备注（可选）',
      inputValidator: (v: string) => (v ?? '').trim().length <= 200 || '备注最多 200 字',
      confirmButtonText: '确定解封',
      cancelButtonText: '取消',
    })
    const note = (value ?? '').trim()
    return note ? { note } : {}
  } catch {
    return null
  }
}

/**
 * 卡密批量操作前的交互：
 * add_time → 输入小时数；set_note → 输入备注；set_devices → 输入设备数；ban → 选择永久 / 期限（可填原因）；
 * unban → 确认并可填备注；其余（含冻结 / 解冻）→ 确认框。
 * 用户取消时返回 null。
 */
export async function askCardAction(
  action: AdminCardAction,
  count: number,
  opts: { allowFreeze?: boolean } = {},
): Promise<CardActionParams | null> {
  if (action === 'ban') return askBanUntil(count, opts)
  if (action === 'unban') return askUnban(count)
  try {
    if (action === 'add_time') {
      const { value } = await ElMessageBox.prompt('增减时长（小时，负数为扣除）', `增减时长（${count} 张）`, {
        inputValue: '24',
        inputValidator: (v: string) => {
          if (!/^-?\d+(\.\d+)?$/.test(v ?? '')) return '请输入数字'
          const n = Number(v)
          if (n === 0) return '时长不能为 0'
          return (
            Math.abs(n) <= LIMITS.cards.addTimeHoursAbsMax ||
            `一次最多增减 ${LIMITS.cards.addTimeHoursAbsMax} 小时（${LIMITS.cards.addTimeHoursAbsMax / 24} 天）`
          )
        },
        confirmButtonText: '确定',
        cancelButtonText: '取消',
      })
      return { hours: Number(value) }
    }
    if (action === 'set_devices') {
      const { value } = await ElMessageBox.prompt('每张卡最多可绑定的设备数（1-100）', `设置设备数（${count} 张）`, {
        inputValue: '1',
        inputPattern: /^(100|[1-9]\d?)$/,
        inputErrorMessage: '请输入 1-100 的整数',
        confirmButtonText: '确定',
        cancelButtonText: '取消',
      })
      return { max_devices: Number(value) }
    }
    if (action === 'add_unbinds') {
      const { value } = await ElMessageBox.prompt(
        '增减该卡可自助解绑的次数（叠加在应用的解绑上限之上，负数为减少；应用不限次数时无效）',
        `增减解绑次数（${count} 张）`,
        {
          inputValue: '1',
          inputPattern: /^-?(1000|[1-9]\d{0,2})$/,
          inputErrorMessage: '请输入 ±1 到 ±1000 的整数',
          confirmButtonText: '确定',
          cancelButtonText: '取消',
        },
      )
      return { unbinds: Number(value) }
    }
    if (action === 'add_points') {
      const { value } = await ElMessageBox.prompt(
        '增减点数（负数为扣除，最低扣到 0）。只对计点卡有效，纯计时卡不受影响',
        `增减点数（${count} 张）`,
        {
          inputValue: '10',
          inputValidator: (v: string) => {
            if (!/^-?\d+$/.test(v ?? '')) return '请输入整数'
            const n = Number(v)
            if (n === 0) return '点数不能为 0'
            return Math.abs(n) <= LIMITS.cards.addPointsAbsMax || `一次最多增减 ${LIMITS.cards.addPointsAbsMax} 点`
          },
          confirmButtonText: '确定',
          cancelButtonText: '取消',
        },
      )
      return { points: Number(value) }
    }
    if (action === 'set_note') {
      const { value } = await ElMessageBox.prompt('备注内容（留空则清除备注）', `设置备注（${count} 张）`, {
        inputValue: '',
        confirmButtonText: '确定',
        cancelButtonText: '取消',
      })
      return { note: value ?? '' }
    }
    const danger = action === 'delete' || action === 'reset'
    const hint = (danger ? '此操作不可恢复。' : '') + (ACTION_HINT[action] ?? '')
    await ElMessageBox.confirm(`确定对 ${count} 张卡密执行「${CARD_ACTION_NAME[action]}」？${hint}`, '确认操作', {
      type: danger ? 'error' : 'warning',
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      confirmButtonClass: danger ? 'el-button--danger' : '',
    })
    return {}
  } catch {
    return null
  }
}
