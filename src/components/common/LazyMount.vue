<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

const emit = defineEmits(['activate'])

/**
 * 视口懒挂载容器：子内容进入视口（含预取边距）前只渲染轻量占位，
 * 不挂载子组件、不发起图片/视频/表格等子资源请求；挂载后保持常驻避免反复重建。
 */
const props = defineProps({
  /** IntersectionObserver rootMargin，提前触发挂载的距离 */
  rootMargin: { type: String, default: '240px 0px' },
  /** 占位容器最小高度（px），减少懒挂载前后的布局抖动 */
  minHeight: { type: Number, default: 180 },
  /** 立即挂载（如首屏首项无需等待） */
  eager: { type: Boolean, default: false },
})

const rootRef = ref(null)
const mounted = ref(props.eager)
let observer = null

const activate = () => {
  if (mounted.value) return
  mounted.value = true
  emit('activate')
}

onMounted(() => {
  if (mounted.value) {
    emit('activate')
    return
  }
  if (typeof IntersectionObserver === 'undefined' || !rootRef.value) {
    activate()
    return
  }
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        activate()
        observer?.disconnect()
        observer = null
      }
    },
    { root: null, rootMargin: props.rootMargin, threshold: 0 },
  )
  observer.observe(rootRef.value)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})
</script>

<template>
  <div ref="rootRef" :style="!mounted && minHeight ? { minHeight: `${minHeight}px` } : undefined">
    <template v-if="mounted">
      <slot />
    </template>
    <slot v-else name="placeholder">
      <div class="bio-card flex h-full min-h-[180px] animate-pulse items-center justify-center p-4 text-xs text-mist">
        滚动加载中…
      </div>
    </slot>
  </div>
</template>
