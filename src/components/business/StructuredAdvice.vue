<script setup>
import { computed } from 'vue'

const props = defineProps({
  data: { type: Object, default: null },
  loading: { type: Boolean, default: false },
  error: { type: String, default: '' },
})

/**
 * 组件白名单：模型返回的 type 只能映射到这里，未知类型一律按中性纯文本渲染。
 * 所有内容都通过 {{ }} 插值，不做原始 HTML 注入。
 */
const TYPE_META = {
  insight: { label: '机理洞察', symbol: '◆', tone: 'text-teal', bg: 'bg-teal/10' },
  caution: { label: '风险提示', symbol: '▲', tone: 'text-sand', bg: 'bg-sand/10' },
  parameter: { label: '参数关注', symbol: '●', tone: 'text-accent', bg: 'bg-accent/10' },
  case: { label: '案例关联', symbol: '◇', tone: 'text-teal', bg: 'bg-teal/10' },
}
const NEUTRAL = { label: '建议', symbol: '·', tone: 'text-mist', bg: 'bg-ink/50' }

const metaFor = (type) => TYPE_META[type] || NEUTRAL

const hasContent = computed(() => Boolean(props.data?.items?.length))
</script>

<template>
  <section class="bio-card p-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="text-sm font-semibold">AI 结构化建议</h3>
      <span class="rounded-md bg-ink/50 px-2 py-0.5 text-[11px] text-mist">
        受控 JSON · 白名单渲染
      </span>
    </div>

    <p v-if="loading" class="mt-3 text-sm text-mist">正在生成结构化建议…</p>
    <p v-else-if="error" class="mt-3 text-sm text-mist">
      结构化建议暂不可用，已保留本地方案分析。
    </p>
    <template v-else-if="hasContent">
      <p class="mt-2 text-sm leading-7 text-paper/90">{{ data.summary }}</p>
      <ul class="mt-3 space-y-2">
        <li
          v-for="(item, index) in data.items"
          :key="`${item.type}-${index}`"
          class="rounded-xl bg-ink/40 p-3"
        >
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-xs" :class="metaFor(item.type).tone">
              {{ metaFor(item.type).symbol }}
            </span>
            <p class="text-sm font-medium text-paper">{{ item.title }}</p>
            <span
              class="rounded px-1.5 py-0.5 text-[10px]"
              :class="[metaFor(item.type).tone, metaFor(item.type).bg]"
            >
              {{ metaFor(item.type).label }}
            </span>
          </div>
          <p class="mt-1 text-sm leading-6 text-mist">{{ item.text }}</p>
        </li>
      </ul>
    </template>
  </section>
</template>
