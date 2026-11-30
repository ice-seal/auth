/**
 * 日期区间（el-date-picker type="daterange"）工具。
 * 选择器的值为 [开始日, 结束日]（本地时间 0 点）；提交时转换为 from = 开始日 00:00:00.000、to = 结束日 23:59:59.999（Unix 毫秒）。
 */
import type { DateRangeQuery } from '@/types'

export type DateRange = [Date, Date]

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999)
}

/** 最近 n 天（含今天） */
function lastDays(n: number): DateRange {
  const today = startOfDay(new Date())
  return [new Date(today.getFullYear(), today.getMonth(), today.getDate() - (n - 1)), today]
}

/** 本月 1 日 ~ 今天 */
function thisMonth(): DateRange {
  const today = startOfDay(new Date())
  return [new Date(today.getFullYear(), today.getMonth(), 1), today]
}

/** 上月 1 日 ~ 上月最后一天 */
function lastMonth(): DateRange {
  const today = new Date()
  return [new Date(today.getFullYear(), today.getMonth() - 1, 1), new Date(today.getFullYear(), today.getMonth(), 0)]
}

/** daterange 快捷选项 */
export const RANGE_SHORTCUTS = [
  { text: '今天', value: () => lastDays(1) },
  { text: '近7天', value: () => lastDays(7) },
  { text: '近30天', value: () => lastDays(30) },
  { text: '本月', value: thisMonth },
  { text: '上月', value: lastMonth },
]

/** 选择器的值 → { from, to }；清空时返回 {}（不限时间） */
export function rangeToQuery(r: DateRange | null | undefined): DateRangeQuery {
  if (!r || !r[0] || !r[1]) return {}
  return { from: startOfDay(r[0]).getTime(), to: endOfDay(r[1]).getTime() }
}
