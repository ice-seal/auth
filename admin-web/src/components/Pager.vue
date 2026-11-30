<script setup lang="ts">
/**
 * 统一分页：右对齐，`total, sizes, prev, pager, next, jumper`；事件直接接 usePagedList 的 onPageChange / onSizeChange。
 */
withDefaults(
  defineProps<{
    total: number
    page: number
    pageSize: number
    pageSizes?: number[]
    /** 紧凑模式（对话框内） */
    small?: boolean
  }>(),
  { pageSizes: () => [20, 50, 100, 200], small: false },
)

const emit = defineEmits<{ 'page-change': [page: number]; 'size-change': [size: number] }>()
</script>

<template>
  <div class="pager" :class="{ small }">
    <el-pagination
      background
      :size="small ? 'small' : 'default'"
      :layout="small ? 'total, prev, pager, next' : 'total, sizes, prev, pager, next, jumper'"
      :total="total"
      :current-page="page"
      :page-size="pageSize"
      :page-sizes="pageSizes"
      :pager-count="small ? 5 : 7"
      @current-change="(p: number) => emit('page-change', p)"
      @size-change="(s: number) => emit('size-change', s)"
    />
  </div>
</template>

<style scoped>
.pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 14px;
}
.pager.small {
  margin-top: 10px;
}
@media (max-width: 960px) {
  .pager :deep(.el-pagination__sizes),
  .pager :deep(.el-pagination__jump) {
    display: none;
  }
}
</style>
