import { getScrollContainer, gsap, ScrollTrigger, prefersReducedMotion } from '@/composables/useGsap'

// 同一帧内挂载的节点合并成一批，交给 ScrollTrigger.batch 统一触发
const INITIAL_CLASS = 'motion-reveal'
const ANIMATING_CLASS = 'motion-animating'
const pending = new Set()
const triggersByEl = new WeakMap()

let flushFrame = 0
let refreshTimer = 0

const settle = (elements) => {
  elements.forEach((el) => {
    el.classList.remove(INITIAL_CLASS, ANIMATING_CLASS)
    gsap.set(el, { clearProps: 'opacity,transform' })
  })
}

const flush = () => {
  flushFrame = 0
  const elements = [...pending]
  pending.clear()
  if (!elements.length) return

  if (prefersReducedMotion()) {
    settle(elements)
    return
  }

  elements.forEach((el) => el.classList.add(ANIMATING_CLASS))

  const triggers = ScrollTrigger.batch(elements, {
    scroller: getScrollContainer(),
    start: 'top 90%',
    once: true,
    onEnter: (batch) =>
      gsap.to(batch, {
        opacity: 1,
        y: 0,
        duration: 0.5,
        ease: 'power2.out',
        stagger: 0.06,
        overwrite: 'auto',
        onComplete: () => settle(batch),
      }),
  })

  triggers.forEach((trigger) => {
    const el = trigger.trigger
    if (!el) return
    const list = triggersByEl.get(el) || []
    list.push(trigger)
    triggersByEl.set(el, list)
  })

  // 异步内容/图片可能改变布局，延迟刷新一次触发器位置
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => ScrollTrigger.refresh(), 120)
}

/** v-reveal：进入视口后淡入上浮；减少动效时直接显示 */
export const reveal = {
  mounted(el) {
    if (prefersReducedMotion()) return
    el.classList.add(INITIAL_CLASS)
    pending.add(el)
    if (!flushFrame) flushFrame = requestAnimationFrame(flush)
  },
  unmounted(el) {
    pending.delete(el)
    const triggers = triggersByEl.get(el)
    if (triggers) triggers.forEach((trigger) => trigger.kill())
    triggersByEl.delete(el)
    el.classList.remove(INITIAL_CLASS, ANIMATING_CLASS)
  },
}
