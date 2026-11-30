// ---------------------------------------------------------------- 通用

export interface ApiEnvelope<T> {
  code: number
  msg: string
  data: T
}

export interface Paged<T> {
  total: number
  page: number
  page_size: number
  items: T[]
}

export interface PageQuery {
  page?: number
  page_size?: number
}

/** 列表排序（服务端排序；prop 为接口支持的字段名） */
export interface ListSort {
  prop: string
  order: 'asc' | 'desc'
}

/** 登录验证码。required 为 true（always 模式）时一开始就显示；auto 模式下连续失败 3 次后接口返回 need_captcha */
export interface CaptchaInfo {
  mode: 'off' | 'auto' | 'always'
  required: boolean
  id?: string
  /** SVG 源码 */
  svg?: string
}
export interface CaptchaAnswer {
  id: string
  code: string
}

/** Unix 毫秒 */
export type Millis = number
/** 金额：分 */
export type Cents = number

// ---------------------------------------------------------------- 日期区间

/** 日期区间（Unix 毫秒） */
export interface DateRangeQuery {
  from?: Millis
  to?: Millis
}
