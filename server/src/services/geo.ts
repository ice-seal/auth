/**
 * IP 归属地。默认关闭；IP_GEO=ip-api 时用 ip-api.com 的免费批量接口查（非商业用途免费，45 次/分钟），
 * 结果缓存 7 天。查询会把用户 IP 发给第三方，是否开启由部署者决定。
 */
import { all, run } from '../db.js';
import { config } from '../config.js';

const TTL = 7 * 86400_000;
const inflight = new Map<string, Promise<void>>();

export function geoEnabled(): boolean {
  return config.ipGeo === 'ip-api';
}

function isPrivate(ip: string): boolean {
  return /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80)/i.test(ip);
}

async function fetchBatch(ips: string[]): Promise<void> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch('http://ip-api.com/batch?fields=query,status,country,regionName,city,isp&lang=zh-CN', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(ips),
      signal: ctrl.signal,
    });
    if (!res.ok) return;
    const rows = (await res.json()) as {
      query: string;
      status: string;
      country?: string;
      regionName?: string;
      city?: string;
      isp?: string;
    }[];
    const now = Date.now();
    for (const r of rows) {
      const loc =
        r.status === 'success'
          ? [r.country, r.regionName, r.city].filter(Boolean).join(' ') + (r.isp ? ' · ' + r.isp : '')
          : '未知';
      run(
        'INSERT INTO ip_geo (ip, location, updated_at) VALUES (?,?,?) ON CONFLICT(ip) DO UPDATE SET location = excluded.location, updated_at = excluded.updated_at',
        r.query,
        loc,
        now,
      );
    }
  } catch {
    /* 查不到就留空，下次再试 */
  } finally {
    clearTimeout(t);
  }
}

/** 返回 ip → 归属地；未开启时返回空对象 */
export async function lookupIps(ips: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!geoEnabled()) return out;
  const want = [...new Set(ips.map((s) => s.trim()).filter(Boolean))].slice(0, 100);
  for (const ip of want) if (isPrivate(ip)) out[ip] = '内网';
  const toQuery = want.filter((ip) => !(ip in out));
  if (toQuery.length === 0) return out;
  const now = Date.now();
  const cached = all<{ ip: string; location: string; updated_at: number }>(
    `SELECT ip, location, updated_at FROM ip_geo WHERE ip IN (${toQuery.map(() => '?').join(',')})`,
    ...toQuery,
  );
  const missing: string[] = [];
  for (const ip of toQuery) {
    const c = cached.find((x) => x.ip === ip);
    if (c && now - c.updated_at < TTL) out[ip] = c.location;
    else missing.push(ip);
  }
  if (missing.length) {
    const key = missing.join(',');
    let p = inflight.get(key);
    if (!p) {
      p = fetchBatch(missing).finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    await p;
    for (const r of all<{ ip: string; location: string }>(
      `SELECT ip, location FROM ip_geo WHERE ip IN (${missing.map(() => '?').join(',')})`,
      ...missing,
    ))
      out[r.ip] = r.location;
  }
  return out;
}
