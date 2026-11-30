import { reactive, ref } from 'vue'
import { getServerInfo, lookupIpGeo } from '@/api/admin'

/** IP 归属地（服务端 IP_GEO 开启时才查，结果在页面间共享） */
const cache = reactive<Record<string, string>>({})
const enabled = ref<boolean | null>(null)
let pending = new Set<string>()
let timer: number | undefined

async function ensureEnabled(): Promise<boolean> {
  if (enabled.value === null) {
    try {
      enabled.value = (await getServerInfo()).ip_geo
    } catch {
      enabled.value = false
    }
  }
  return enabled.value
}

async function flush(): Promise<void> {
  const ips = [...pending]
  pending = new Set()
  if (!ips.length || !(await ensureEnabled())) return
  for (let i = 0; i < ips.length; i += 100) {
    try {
      const r = await lookupIpGeo(ips.slice(i, i + 100))
      Object.assign(cache, r.items)
    } catch {
      /* http 层已提示 */
    }
  }
}

export function useIpGeo() {
  /** 登记要查的 IP，稍后合并一次请求 */
  function want(ips: (string | null | undefined)[]): void {
    for (const ip of ips) if (ip && !(ip in cache)) pending.add(ip)
    if (pending.size && timer === undefined) {
      timer = window.setTimeout(() => {
        timer = undefined
        flush()
      }, 50)
    }
  }
  const geoOf = (ip: string | null | undefined): string => (ip ? (cache[ip] ?? '') : '')
  return { enabled, want, geoOf, ensureEnabled }
}
