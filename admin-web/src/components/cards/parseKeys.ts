/** 把粘贴的文本拆成卡号：换行 / 逗号 / 空白分隔，转大写、去重，最多 1000 */
export function parseKeys(text: string, max = 1000): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of text.split(/[\s,;，；]+/)) {
    const k = raw.trim().toUpperCase()
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(k)
    if (out.length >= max) break
  }
  return out
}
