import axios, { type AxiosError, type AxiosInstance, type AxiosRequestConfig, type AxiosResponse } from 'axios'
import { ElMessage } from 'element-plus'
import type { ApiEnvelope } from '@/types'

/** 查询参数：空字符串 / null / undefined 会被丢弃 */
export type QueryParams = Record<string, string | number | boolean | null | undefined>

export interface HttpOptions {
  /** 例如 /admin/api */
  baseURL: string
  /** 读取当前 token */
  getToken: () => string
  /** 401 时调用：清除 token 并跳转到对应的登录页 */
  onUnauthorized: () => void
  /** 除 401 外，按「未登录」处理的业务 code（例如代理端 2004 = 代理已冻结 / 过期 / 删除） */
  unauthorizedCodes?: number[]
}

export interface RequestOptions {
  /** 失败时不弹出 ElMessage（调用方自行处理） */
  silent?: boolean
  /** 401 时不跳转登录页（登录接口本身） */
  skipAuthRedirect?: boolean
}

export interface HttpClient {
  get<T>(url: string, params?: object, opts?: RequestOptions): Promise<T>
  post<T>(url: string, body?: unknown, opts?: RequestOptions): Promise<T>
  put<T>(url: string, body?: unknown, opts?: RequestOptions): Promise<T>
  del<T>(url: string, opts?: RequestOptions): Promise<T>
  /** 带 Bearer 头下载文件（blob），并触发浏览器保存。给了 body 就用 POST 把条件放在请求体里（条件太长、放不进地址时） */
  download(url: string, params?: object, fallbackName?: string, body?: object): Promise<void>
  /** 以 application/octet-stream 原始字节 PUT 一个文件 */
  upload<T>(url: string, file: Blob, params?: object, opts?: RequestOptions): Promise<T>
}

/** 业务错误：code 为接口返回的 code（或 HTTP 状态） */
export class ApiError extends Error {
  readonly code: number
  /** 接口信封里的 data（例如登录失败时的 { need_captcha }） */
  readonly data: unknown
  constructor(code: number, msg: string, data?: unknown) {
    super(msg)
    this.name = 'ApiError'
    this.code = code
    this.data = data
  }
}

function cleanParams(params?: object): QueryParams | undefined {
  if (!params) return undefined
  const out: QueryParams = {}
  for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
    if (v === '' || v === null || v === undefined) continue
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v
  }
  return out
}

function isEnvelope(v: unknown): v is ApiEnvelope<unknown> {
  return typeof v === 'object' && v !== null && 'code' in v && typeof (v as { code: unknown }).code === 'number'
}

async function readBlobError(data: unknown): Promise<string | null> {
  if (data instanceof Blob) {
    try {
      const text = await data.text()
      const json: unknown = JSON.parse(text)
      if (isEnvelope(json)) return json.msg
      return text || null
    } catch {
      return null
    }
  }
  return null
}

function filenameFromDisposition(header: unknown): string | null {
  if (typeof header !== 'string') return null
  const star = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(header)
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''))
    } catch {
      /* fallthrough */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header)
  return plain?.[1] ?? null
}

export function saveBlob(blob: Blob, filename: string): void {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

export function createHttp(options: HttpOptions): HttpClient {
  const instance: AxiosInstance = axios.create({
    baseURL: options.baseURL,
    timeout: 30000,
  })

  instance.interceptors.request.use((config) => {
    const token = options.getToken()
    if (token) config.headers.set('Authorization', `Bearer ${token}`)
    return config
  })

  let redirecting = false
  /** 返回 true 表示本次触发了跳转；并发的多个 401 只跳转 / 提示一次 */
  function handleUnauthorized(): boolean {
    if (redirecting) return false
    redirecting = true
    options.onUnauthorized()
    setTimeout(() => (redirecting = false), 1500)
    return true
  }

  function fail(code: number, msg: string, opts: RequestOptions, data?: unknown): never {
    if ((code === 401 || options.unauthorizedCodes?.includes(code)) && !opts.skipAuthRedirect) {
      const first = handleUnauthorized()
      if (first && !opts.silent) ElMessage.error(msg || '登录已过期，请重新登录')
      throw new ApiError(code, msg, data)
    }
    if (!opts.silent) ElMessage.error(msg)
    throw new ApiError(code, msg, data)
  }

  async function request<T>(config: AxiosRequestConfig, opts: RequestOptions = {}): Promise<T> {
    let res: AxiosResponse<unknown>
    try {
      res = await instance.request<unknown>(config)
    } catch (e) {
      const err = e as AxiosError<unknown>
      const status = err.response?.status ?? 0
      const body = err.response?.data
      let msg: string
      if (isEnvelope(body)) msg = body.msg
      else if (status) msg = `请求失败（HTTP ${status}）`
      else if (err.code === 'ECONNABORTED') msg = '请求超时'
      else msg = '网络错误，无法连接服务器'
      return fail(
        isEnvelope(body) && body.code ? body.code : status || -1,
        msg || '请求失败',
        opts,
        isEnvelope(body) ? body.data : undefined,
      )
    }
    const body = res.data
    if (!isEnvelope(body)) return fail(-1, '服务器返回了无法识别的数据', opts)
    if (body.code !== 0) return fail(body.code, body.msg || '请求失败', opts, body.data)
    return body.data as T
  }

  return {
    get: <T>(url: string, params?: object, opts?: RequestOptions) =>
      request<T>({ method: 'GET', url, params: cleanParams(params) }, opts),
    post: <T>(url: string, body?: unknown, opts?: RequestOptions) =>
      request<T>({ method: 'POST', url, data: body ?? {} }, opts),
    put: <T>(url: string, body?: unknown, opts?: RequestOptions) =>
      request<T>({ method: 'PUT', url, data: body ?? {} }, opts),
    del: <T>(url: string, opts?: RequestOptions) => request<T>({ method: 'DELETE', url }, opts),
    upload: <T>(url: string, file: Blob, params?: object, opts?: RequestOptions) =>
      request<T>(
        {
          method: 'PUT',
          url,
          params: cleanParams(params),
          data: file,
          headers: { 'Content-Type': 'application/octet-stream' },
          timeout: 600000,
        },
        opts,
      ),

    async download(url: string, params?: object, fallbackName = 'cards.txt', body?: object): Promise<void> {
      let res: AxiosResponse<Blob>
      try {
        // 下载单独给长超时（实例默认 30 秒，大文件在慢链路上不够）
        res = await instance.request<Blob>(
          body
            ? { method: 'POST', url, data: cleanParams(body) ?? {}, responseType: 'blob', timeout: 600000 }
            : { method: 'GET', url, params: cleanParams(params), responseType: 'blob', timeout: 600000 },
        )
      } catch (e) {
        const err = e as AxiosError<unknown>
        const status = err.response?.status ?? 0
        const msg = (await readBlobError(err.response?.data)) || (status ? `下载失败（HTTP ${status}）` : '网络错误')
        return fail(status || -1, msg, {})
      }
      // 服务端可能以 200 + JSON 信封返回错误。带 Content-Disposition: attachment 的一定是文件本身
      // （资源文件自己的类型就可能是 application/json，不能一律当成错误信封）
      const type = String(res.headers['content-type'] ?? '')
      const isAttachment = /attachment/i.test(String(res.headers['content-disposition'] ?? ''))
      if (type.includes('application/json') && !isAttachment) {
        const msg = await readBlobError(res.data)
        return fail(-1, msg || '下载失败', {})
      }
      const name = filenameFromDisposition(res.headers['content-disposition']) || fallbackName
      saveBlob(res.data, name)
    },
  }
}
