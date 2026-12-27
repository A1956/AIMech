<script setup>
import { computed, ref } from 'vue'
import { VideoPlay } from '@element-plus/icons-vue'
import { useCaseVideos } from '@/composables/useCaseVideos'
import { difficultyTone } from '@/utils/format'

const props = defineProps({
  item: { type: Object, required: true },
  index: { type: Number, default: 0 },
  /** 首屏优先图片（前 3 张）设为 true，其余保持懒加载 */
  priority: { type: Boolean, default: false },
})

const { find } = useCaseVideos()
const shortVideo = computed(() => find(props.item.id))

const loaded = ref(false)
const failed = ref(false)
const fallbackSrc = computed(() => String(props.item.cover || '').replace(/\.(jpe?g|png|webp)$/i, '.svg'))
const activeSrc = computed(() => (failed.value && fallbackSrc.value ? fallbackSrc.value : props.item.cover))

const onLoad = () => {
  loaded.value = true
}
const onError = (event) => {
  if (!failed.value && fallbackSrc.value && fallbackSrc.value !== props.item.cover) {
    failed.value = true
    loaded.value = false
    event.target.src = fallbackSrc.value
    return
  }
  failed.value = true
  loaded.value = false
}
</script>

<template>
  <router-link
    :to="`/learn/cases/${item.id}`"
    class="bio-card can-lift rise-in block overflow-hidden"
    :style="{ '--i': index }"
  >
    <div class="case-cover-ring relative m-3 h-36 overflow-hidden rounded-xl bg-ink">
      <div
        v-if="!loaded"
        class="absolute inset-0 animate-pulse bg-gradient-to-br from-white/5 via-white/10 to-white/5"
        aria-hidden="true"
      />
      <img
        :src="activeSrc"
        :alt="item.title"
        class="h-full w-full object-cover transition-all duration-500 ease-out group-hover:scale-105"
        :class="loaded ? 'opacity-100' : 'opacity-0'"
        :loading="priority ? 'eager' : 'lazy'"
        :fetchpriority="priority ? 'high' : 'low'"
        decoding="async"
        @load="onLoad"
        @error="onError"
      />
      <span
        v-if="shortVideo"
        class="absolute bottom-3 left-3 flex items-center gap-1 rounded-full border border-white/20 bg-ink/85 px-2.5 py-1 text-[11px] font-medium text-accent shadow-sm backdrop-blur"
      >
        <el-icon :size="12"><VideoPlay /></el-icon>
        视频
      </span>
      <span
        class="absolute right-3 top-3 rounded-full bg-panel/90 px-2.5 py-1 text-xs font-medium shadow-sm backdrop-blur"
        :class="difficultyTone(item.difficulty)"
      >
        {{ item.difficulty }}
      </span>
    </div>
    <div class="p-4">
      <h3 class="line-clamp-2 text-[0.95rem] font-semibold text-paper">{{ item.title }}</h3>
      <p class="mt-2 line-clamp-2 text-sm text-mist">{{ item.principle }}</p>
      <div class="mt-3 flex flex-wrap gap-1.5">
        <span
          v-for="tag in item.tags.slice(0, 3)"
          :key="tag"
          class="rounded-md bg-teal/15 px-2 py-0.5 text-xs text-accent"
        >
          {{ tag }}
        </span>
      </div>
      <div class="mt-3 flex items-center justify-between text-xs text-mist">
        <span>浏览 {{ item.views }}</span>
        <span>收藏 {{ item.likes }}</span>
      </div>
    </div>
  </router-link>
</template>
