/**
 * 卡密列表筛选的共用工具（管理端 / 代理端）：路由参数读取、时间筛选转换。
 * 按应用、卡种、生成者（含下级）、生成 / 激活时间筛选后看「共 N 张，已激活 M 张」并导出。
 */
import type { LocationQuery } from 'vue-router'
import type { CardFilterQuery, CardPage, CardTimeField } from '@/types'
import { type DateRange, rangeToQuery } from '@/utils/dateRange'

export const CARD_TIME_FIELD_OPTIONS: { value: CardTimeField; label: string }[] = [
  { value: 'created', label: '按生成时间' },
  { value: 'activated', label: '按激活时间' },
]

/** 路由 query 中的字符串参数（数组 / 缺失时为 ''） */
export function queryStr(query: LocationQuery, key: string): string {
  const v = query[key]
  return typeof v === 'string' ? v : ''
}

/** 路由 query 中的正整数参数，无效时为 undefined */
export function queryPositiveInt(query: LocationQuery, key: string): number | undefined {
  const n = Number(queryStr(query, key))
  return Number.isInteger(n) && n > 0 ? n : undefined
}

/** 路由 query 的 time_field（缺省 created） */
export function queryTimeField(query: LocationQuery): CardTimeField {
  return queryStr(query, 'time_field') === 'activated' ? 'activated' : 'created'
}

/** 路由 query 的 from / to（Unix 毫秒）→ 日期区间；无 from 时为 null，无 to 时到今天 */
export function queryRange(query: LocationQuery): DateRange | null {
  const from = queryPositiveInt(query, 'from')
  if (from === undefined) return null
  const to = queryPositiveInt(query, 'to')
  return [new Date(from), to !== undefined && to >= from ? new Date(to) : new Date()]
}

/** 时间筛选 → { from, to, time_field }；未选日期时不限时间（不带 time_field） */
export function cardTimeQuery(range: DateRange | null | undefined, field: CardTimeField): CardFilterQuery {
  const r = rangeToQuery(range)
  return r.from === undefined ? {} : { ...r, time_field: field }
}

/** 列表响应中的已激活数（旧后端无该字段时为 null） */
export function activatedOf(page: object | null): number | null {
  const v = page ? (page as Partial<CardPage>).activated : undefined
  return typeof v === 'number' ? v : null
}
