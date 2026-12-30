<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { fetchCases } from '@/api/case'
import CaseCard from '@/components/business/CaseCard.vue'
import BackToTop from '@/components/common/BackToTop.vue'
import LazyMount from '@/components/common/LazyMount.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import StateView from '@/components/common/StateView.vue'
import { useRevealOnScroll } from '@/composables/useRevealOnScroll'
import { DIFFICULTIES, SORT_OPTIONS } from '@/types'

const route = useRoute()
const router = useRouter()

const PAGE_SIZES = [6, 9, 12]
const DEFAULT_PAGE_SIZE = 6
const toPositiveInt = (value, fallback) => {
  const n = Number(Array.isArray(value) ? value[0] : value)
  return Number.isInteger(n) && n > 0 ? n : fallback
}
const readPageSize = (value) => {
  const n = toPositiveInt(value, DEFAULT_PAGE_SIZE)
  return PAGE_SIZES.includes(n) ? n : DEFAULT_PAGE_SIZE
}

const keyword = ref('')
const tag = ref('')
const difficulty = ref('')
const sort = ref('createdAt')
const allCases = ref([])
const sourceError = ref('')
const sourceLoading = ref(true)
const page = ref(toPositiveInt(route.query.page, 1))
const pageSize = ref(readPageSize(route.query.size))

/** 首屏直接挂载/优先出图的卡片数：按网格列数 × 2 行计算，避免首屏出现占位闪烁 */
const eagerCount = ref(3)
const updateEagerCount = () => {
  const w = typeof window === 'undefined' ? 1280 : window.innerWidth
  eagerCount.value = w >= 1280 ? 6 : w >= 768 ? 4 : 2
}
updateEagerCount()

const allTags = computed(() => {
  const set = new Set()
  allCases.value.forEach((item) => item.tags?.forEach((t) => set.add(t)))
  return [...set]
})

const filtered = computed(() => {
  const key = keyword.value.trim().toLowerCase()
  let list = [...allCases.value]
  if (key) {
    list = list.filter((item) => {
      const blob = [item.title, item.bioPrototype, item.principle, item.structure, ...(item.tags || [])]
        .join(' ')
        .toLowerCase()
      return blob.includes(key)
    })
  }
  if (tag.value) list = list.filter((item) => item.tags?.includes(tag.value))
  if (difficulty.value) list = list.filter((item) => item.difficulty === difficulty.value)
  list.sort((a, b) => {
    if (sort.value === 'views' || sort.value === 'likes') return Number(b[sort.value]) - Number(a[sort.value])
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  })
  return list
})

const totalPages = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize.value)))
const list = computed(() => {
  const maxPage = Math.max(1, Math.ceil(filtered.value.length / pageSize.value))
  const current = Math.min(page.value, maxPage)
  return filtered.value.slice((current - 1) * pageSize.value, current * pageSize.value)
})

const { isVisible, setRevealRef, reset } = useRevealOnScroll(list)

/** 显式分页只把页码与每页条数写入 URL，默认状态保持 URL 干净 */
const syncUrl = () => {
  const query = { ...route.query }
  if (page.value > 1) query.page = String(page.value)
  else delete query.page
  if (pageSize.value !== DEFAULT_PAGE_SIZE) query.size = String(pageSize.value)
  else delete query.size
  router.replace({ path: route.path, query }).catch(() => {})
}

const loadSource = async (force = false) => {
  sourceLoading.value = true
  sourceError.value = ''
  try {
    const res = await fetchCases({ _sort: 'createdAt', _order: 'desc' }, { force: force === true })
    allCases.value = res.list
  } catch (err) {
    sourceError.value = err.userMessage || '案例加载失败'
  } finally {
    sourceLoading.value = false
    await nextTick()
    reset()
  }
}

watch([keyword, tag, difficulty, sort], () => {
  page.value = 1
})

watch(pageSize, () => {
  page.value = 1
})

// 数据刷新后若当前页超出总页数（如筛选结果减少），自动收敛到最后一页
watch(totalPages, (max) => {
  if (page.value > max) page.value = max
})

watch([page, pageSize], async () => {
  syncUrl()
  await nextTick()
  reset()
})

// 浏览器前进/后退或外部链接带 ?page=&size= 时同步本地分页状态
watch(
  () => route.query,
  (query) => {
    const nextPage = toPositiveInt(query.page, 1)
    const nextSize = readPageSize(query.size)
    if (nextPage !== page.value) page.value = nextPage
    if (nextSize !== pageSize.value) pageSize.value = nextSize
  },
)

onMounted(() => {
  window.addEventListener('resize', updateEagerCount, { passive: true })
  loadSource()
})

onUnmounted(() => {
  window.removeEventListener('resize', updateEagerCount)
})
</script>

<template>
  <div>
    <PageHeader title="案例库" subtitle="智慧搜索：按生物原型、仿生机理、经典机械结构与工程参数检索；显式分页浏览，卡片按需渲染。" />

    <div class="bio-card mb-5 p-4">
      <p class="mb-3 text-xs font-medium text-accent">智慧搜索</p>
      <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <el-input v-model="keyword" clearable placeholder="搜索标题 / 机理 / 标签" />
        <el-select v-model="tag" clearable placeholder="标签筛选" class="w-full">
          <el-option v-for="item in allTags" :key="item" :label="item" :value="item" />
        </el-select>
        <el-select v-model="difficulty" clearable placeholder="难度" class="w-full">
          <el-option v-for="item in DIFFICULTIES" :key="item" :label="item" :value="item" />
        </el-select>
        <el-select v-model="sort" placeholder="排序" class="w-full">
          <el-option v-for="item in SORT_OPTIONS" :key="item.value" :label="item.label" :value="item.value" />
        </el-select>
      </div>
    </div>

    <StateView
      :loading="sourceLoading"
      :error="sourceError"
      :empty="!filtered.length"
      empty-title="没有匹配的案例"
      empty-text="试试清空标签或换一个关键词。"
      @retry="loadSource(true)"
    >
      <template #loading>
        <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <div v-for="n in 6" :key="n" class="bio-card p-4"><el-skeleton animated :rows="4" /></div>
        </div>
      </template>

      <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <div
          v-for="(item, index) in list"
          :key="item.id"
          class="case-reveal"
          :class="{ 'is-shown': isVisible(item.id) }"
          :data-reveal-id="item.id"
          :ref="setRevealRef(item.id)"
        >
          <LazyMount :min-height="340" :eager="index < eagerCount" root-margin="200px 0px">
            <CaseCard :item="item" :index="index" :priority="index < eagerCount" />
          </LazyMount>
        </div>
      </div>
      <div v-if="filtered.length" class="mt-6 flex flex-wrap items-center justify-between gap-3">
        <p class="text-xs text-mist">共 {{ filtered.length }} 个案例 · 第 {{ page }} / {{ totalPages }} 页</p>
        <el-pagination
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :page-sizes="PAGE_SIZES"
          :total="filtered.length"
          layout="sizes, prev, pager, next, jumper"
          background
        />
      </div>
    </StateView>

    <BackToTop :threshold="260" />
  </div>
</template>
