import { ref, shallowRef, type Ref } from 'vue'
import type { PageQuery, Paged } from '@/types'

/**
 * 分页列表：维护 items / total / page / pageSize / loading。
 * buildQuery 每次加载时调用，返回当前筛选条件（空值会被 http 层丢弃）。
 * last 为最近一次成功加载的完整响应（用于读取分页字段以外的附加字段）。
 */
export function usePagedList<T, Q extends object>(
  fetcher: (q: Q & PageQuery) => Promise<Paged<T>>,
  buildQuery: () => Q,
  defaultPageSize = 20,
) {
  const items = shallowRef<T[]>([]) as Ref<T[]>
  const total = ref(0)
  const page = ref(1)
  const pageSize = ref(defaultPageSize)
  const loading = ref(false)
  const last = shallowRef<Paged<T> | null>(null)
  let seq = 0

  async function load(): Promise<void> {
    const mySeq = ++seq
    loading.value = true
    try {
      const r = await fetcher({ ...buildQuery(), page: page.value, page_size: pageSize.value })
      if (mySeq !== seq) return
      last.value = r
      items.value = r.items
      total.value = r.total
    } catch {
      /* 错误已由 http 层提示 */
    } finally {
      if (mySeq === seq) loading.value = false
    }
  }

  /** 回到第一页并查询 */
  function search(): Promise<void> {
    page.value = 1
    return load()
  }

  function onPageChange(p: number): void {
    page.value = p
    load()
  }

  function onSizeChange(s: number): void {
    pageSize.value = s
    page.value = 1
    load()
  }

  return { items, total, page, pageSize, loading, last, load, search, onPageChange, onSizeChange }
}
