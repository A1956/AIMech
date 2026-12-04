import { onBeforeUnmount } from 'vue'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'

gsap.registerPlugin(ScrollTrigger)
ScrollTrigger.config({ ignoreMobileResize: true })

// 开发期便于验收「离开路由后 ScrollTrigger 归零」
if (import.meta.env.DEV) window.__bioMotion = { gsap, ScrollTrigger }

export { gsap, ScrollTrigger }

/** 系统是否要求减少动效 */
export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * 应用的真实滚动容器。DefaultLayout 的 main 带 overflow-y-auto，但外层只有
 * min-h-screen，内容撑高后实际由 window 滚动；因此需要确认 main 真的可滚动，
 * 否则回退 window，避免所有 ScrollTrigger 绑到不可滚动的元素上。
 */
export const getScrollContainer = () => {
  if (typeof document === 'undefined') return window
  const el = document.querySelector('[data-scroll-root]')
  if (!el) return window
  const overflowY = window.getComputedStyle(el).overflowY
  // 横向滚动条会让 clientHeight 比 scrollHeight 小 8~17px，不能据此判定为纵向滚动容器；
  // 只有存在明显纵向滚动余量时才使用 main，否则真实滚动发生在 window。
  const canScroll = /(auto|scroll|overlay)/.test(overflowY) && el.scrollHeight - el.clientHeight > 24
  return canScroll ? el : window
}

/** 低端设备判断：用于关闭视差 / scrub 等重动效 */
export const isLowPowerDevice = () => {
  if (typeof navigator === 'undefined') return false
  const cores = Number(navigator.hardwareConcurrency || 8)
  const memory = Number(navigator.deviceMemory || 8)
  return cores <= 4 || memory <= 4
}

/**
 * 页面级 GSAP 作用域：所有动画与 ScrollTrigger 都挂在 scope 内，
 * 组件卸载时统一 revert，避免 HMR / 路由切换残留实例。
 * @param {import('vue').Ref<HTMLElement | null>} scopeRef
 */
export const useGsapScope = (scopeRef) => {
  const scopes = new Set()

  const create = (build) => {
    const ctx = gsap.context(build, scopeRef?.value || undefined)
    scopes.add(ctx)
    return ctx
  }

  onBeforeUnmount(() => {
    scopes.forEach((ctx) => ctx.revert())
    scopes.clear()
  })

  return { gsap, ScrollTrigger, create }
}
