<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'

/**
 * AI 伴学吉祥物（互动版）
 * - 加载层：居中显示吉祥物，路由就绪 + 最短时长后淡出移除
 * - 浮标：默认右下角，三层结构分离位移 / 视线跟随 / 动画，互不冲突
 *   · bubble：定位（transform 直接写 DOM，避免响应式高频渲染）
 *   · stage ：鼠标靠近时头部/视线朝光标方向平滑偏转（rAF lerp）
 *   · anim ：待机 4 款俏皮动画随机循环；飞行 / 坐下喘气对应姿态动画
 * - 拖拽：pointerdown 后移动超阈值即切换「飞行动画」，元素跟随光标（rAF 合并、<100ms）
 * - 松手：提交落点位置 → 播放「坐下喘气」过渡 → 回到待机循环
 * - 完全透明 PNG，无任何底色 / 边框 / 背景图层
 */
const router = useRouter()

// 每个姿态两帧：frame A（翅膀平展）+ frame B（翅膀上扬），交叉淡入形成扇翅
const SRC = {
  idle: { a: '/media/mascot-base.png', b: '/media/mascot-base-flap.png' },
  fly: { a: '/media/mascot-fly.png', b: '/media/mascot-fly-flap.png' },
  sit: { a: '/media/mascot-sit.png', b: '/media/mascot-sit.png' }
}
const POSE_IDLE = 'idle'
const POSE_FLY = 'fly'
const POSE_SIT = 'sit'

const MARGIN = 8 // 距屏幕边缘最小距离（px）
const CLICK_THRESHOLD = 6 // 移动距离小于该值视为点击
const FADE_MS = 300
const LOAD_MIN_MS = 700 // 加载层最少展示时长
const SIT_MS = 1500 // 坐下喘气动画时长

const LOOK_RADIUS = 300 // 鼠标进入此半径才触发视线跟随
const MAX_LOOK_X = 4 // 视线跟随最大平移（px）
const MAX_LOOK_Y = 3
const MAX_LOOK_ROT = 5 // 视线跟随最大旋转（deg）

const IDLE_ANIMS = ['wiggle', 'bounce', 'tilt', 'blink']

const HIDDEN_KEY = 'bio-mascot-hidden'

const size = ref(84)
const pos = ref({ x: 0, y: 0 })
const pose = ref(POSE_IDLE)
const anim = ref('') // 当前待机动画名
const animKey = ref(0) // 递增以强制重启动画
const dragging = ref(false)
const phase = ref('loading') // loading | fading | done
const dialogVisible = ref(false)
const initialized = ref(false)
const hidden = ref(false)
const reduceMotion = ref(false)

const overlayHidden = computed(() => phase.value === 'done')
// 当前姿态的两帧（A=平展 / B=上扬）
const poseFrames = computed(() => SRC[pose.value])
// 扇翅是否激活（待机慢扇 / 飞行快扇；坐下不扇）
const flapping = computed(() => pose.value === POSE_IDLE || pose.value === POSE_FLY)
const animClass = computed(() => {
  const list = ['pose-' + pose.value]
  if (anim.value) list.push('anim-' + anim.value)
  if (flapping.value) list.push('flap-' + pose.value)
  return list
})

// DOM 引用
const bubbleEl = ref(null)
const stageEl = ref(null)

// 非响应式状态（拖拽 / 视线高频更新走直接 DOM，不触发渲染）
let hasMoved = false
let startX = 0
let startY = 0
let startPosX = 0
let startPosY = 0
let dragRaf = false
let dragX = 0
let dragY = 0

let resizeTimer = 0
let loadTimer = 0
let idleTimer = 0
let sitTimer = 0

// 视线跟随
let lookRaf = false
let curLx = 0
let curLy = 0
let curRot = 0
let tgtLx = 0
let tgtLy = 0
let tgtRot = 0
const lastPointer = { x: -9999, y: -9999, active: false }
let lookLastMove = 0

const clamp = (v, min, max) => Math.min(Math.max(v, min), max)

const updateSize = () => {
  size.value = window.innerWidth < 640 ? 64 : 84
  clampIntoView()
}

const clampIntoView = () => {
  const w = window.innerWidth
  const h = window.innerHeight
  const maxX = Math.max(MARGIN, w - size.value - MARGIN)
  const maxY = Math.max(MARGIN, h - size.value - MARGIN)
  pos.value.x = clamp(pos.value.x, MARGIN, maxX)
  pos.value.y = clamp(pos.value.y, MARGIN, maxY)
}

const setDefaultPos = () => {
  // 默认停靠：右侧边缘、约 1/3 视口高度，避开右下角发送按钮与中部主题按钮
  pos.value.x = window.innerWidth - size.value - 20
  pos.value.y = Math.round(window.innerHeight / 3 - size.value / 2)
  clampIntoView()
}

// 定位：直接写 transform，不通过响应式逐帧驱动
const renderPos = () => {
  const el = bubbleEl.value
  if (!el) return
  el.style.transform = `translate3d(${pos.value.x}px, ${pos.value.y}px, 0)`
}

/* ============ 拖拽（直接 DOM + rAF 合并，保证 <100ms 跟手） ============ */
const applyDrag = () => {
  dragRaf = false
  const el = bubbleEl.value
  if (!el) return
  el.style.transform = `translate3d(${dragX}px, ${dragY}px, 0)`
}

const onDragMove = (e) => {
  e.preventDefault()
  const dx = e.clientX - startX
  const dy = e.clientY - startY
  // 首次越过阈值才判定为拖拽，避免点击时闪切成飞行
  if (!hasMoved && Math.hypot(dx, dy) > CLICK_THRESHOLD) {
    hasMoved = true
    cancelIdle()
    pose.value = POSE_FLY
    anim.value = ''
    resetLook()
  }
  const w = window.innerWidth
  const h = window.innerHeight
  const maxX = Math.max(MARGIN, w - size.value - MARGIN)
  const maxY = Math.max(MARGIN, h - size.value - MARGIN)
  dragX = clamp(startPosX + dx, MARGIN, maxX)
  dragY = clamp(startPosY + dy, MARGIN, maxY)
  if (!dragRaf) {
    dragRaf = true
    requestAnimationFrame(applyDrag)
  }
}

const onDragUp = (e) => {
  if (dragRaf) applyDrag()
  dragging.value = false
  bubbleEl.value?.releasePointerCapture?.(e.pointerId)
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointerup', onDragUp)

  const moved = hasMoved
  hasMoved = false

  if (!moved) {
    // 未发生有效移动 → 点击，弹出对话框
    dialogVisible.value = true
    return
  }
  // 拖拽结束：提交落点（transform 已在光标处，pos 同步即可，无跳变）→ 坐下喘气 → 待机
  pos.value.x = dragX
  pos.value.y = dragY
  playSit()
}

const onPointerDown = (e) => {
  if (phase.value !== 'done') return
  hasMoved = false
  dragging.value = true
  startX = e.clientX
  startY = e.clientY
  startPosX = pos.value.x
  startPosY = pos.value.y
  dragX = startPosX
  dragY = startPosY
  cancelIdle()
  bubbleEl.value?.setPointerCapture?.(e.pointerId)
  window.addEventListener('pointermove', onDragMove, { passive: false })
  window.addEventListener('pointerup', onDragUp)
}

/* ============ 视线跟随（鼠标靠近时头部朝光标偏转） ============ */
const resetLook = () => {
  tgtLx = 0
  tgtLy = 0
  tgtRot = 0
  lastPointer.active = false
  curLx = 0
  curLy = 0
  curRot = 0
  if (stageEl.value) stageEl.value.style.transform = 'translate3d(0,0,0) rotate(0deg)'
}

const computeLook = () => {
  const el = bubbleEl.value
  if (!el || !lastPointer.active) {
    tgtLx = 0; tgtLy = 0; tgtRot = 0
    return
  }
  const r = el.getBoundingClientRect()
  const cx = r.left + r.width / 2
  const cy = r.top + r.height / 2
  const dx = lastPointer.x - cx
  const dy = lastPointer.y - cy
  const dist = Math.hypot(dx, dy)
  if (dist < LOOK_RADIUS && dist > 0.1) {
    const s = 1 - dist / LOOK_RADIUS // 越近偏转越大
    const ux = dx / dist
    const uy = dy / dist
    tgtLx = ux * MAX_LOOK_X * s
    tgtLy = uy * MAX_LOOK_Y * s
    tgtRot = clamp((Math.atan2(dy, dx) * 180) / Math.PI, -MAX_LOOK_ROT, MAX_LOOK_ROT) * 0.6
  } else {
    tgtLx = 0
    tgtLy = 0
    tgtRot = 0
  }
}

const lookStep = () => {
  lookRaf = false
  if (reduceMotion.value || pose.value !== POSE_IDLE || dragging.value || phase.value !== 'done') {
    tgtLx = 0; tgtLy = 0; tgtRot = 0
  } else {
    computeLook()
  }
  // lerp 平滑趋近目标
  curLx += (tgtLx - curLx) * 0.25
  curLy += (tgtLy - curLy) * 0.25
  curRot += (tgtRot - curRot) * 0.25
  if (stageEl.value) {
    stageEl.value.style.transform =
      `translate3d(${curLx.toFixed(2)}px, ${curLy.toFixed(2)}px, 0) rotate(${curRot.toFixed(2)}deg)`
  }
  const settled = Math.abs(curLx) < 0.05 && Math.abs(curLy) < 0.05 && Math.abs(curRot) < 0.05
  const keepAlive = lastPointer.active && performance.now() - lookLastMove < 600
  if (!settled || keepAlive) ensureLookLoop()
}

const ensureLookLoop = () => {
  if (lookRaf) return
  lookRaf = true
  requestAnimationFrame(lookStep)
}

const onGlobalPointerMove = (e) => {
  lastPointer.x = e.clientX
  lastPointer.y = e.clientY
  lastPointer.active = true
  lookLastMove = performance.now()
  if (!hidden.value && pose.value === POSE_IDLE && !dragging.value && phase.value === 'done') {
    ensureLookLoop()
  }
}

/* ============ 待机随机动画 / 坐下喘气 ============ */
const cancelIdle = () => {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = 0
  }
}

const scheduleIdle = () => {
  cancelIdle()
  if (pose.value !== POSE_IDLE) return
  const delay = 2800 + Math.random() * 4200 // 2.8s ~ 7s 随机间隔
  idleTimer = setTimeout(playIdleAnim, delay)
}

const playIdleAnim = () => {
  cancelIdle()
  if (pose.value !== POSE_IDLE) return
  const name = IDLE_ANIMS[Math.floor(Math.random() * IDLE_ANIMS.length)]
  animKey.value += 1
  anim.value = name
  const dur = 650 + Math.random() * 450 // 650 ~ 1100ms
  idleTimer = setTimeout(() => {
    anim.value = ''
    scheduleIdle()
  }, dur)
}

const cancelSit = () => {
  if (sitTimer) {
    clearTimeout(sitTimer)
    sitTimer = 0
  }
}

const playSit = () => {
  cancelIdle()
  cancelSit()
  pose.value = POSE_SIT
  anim.value = ''
  resetLook()
  sitTimer = setTimeout(() => {
    sitTimer = 0
    pose.value = POSE_IDLE
    scheduleIdle()
    ensureLookLoop() // 回到待机后恢复视线跟随
  }, SIT_MS)
}

/* ============ 隐藏 / 唤醒 ============ */
const hideMascot = () => {
  hidden.value = true
  dialogVisible.value = false
  cancelIdle()
  cancelSit()
  resetLook()
  try { localStorage.setItem(HIDDEN_KEY, '1') } catch { /* ignore */ }
}

const wakeMascot = async () => {
  hidden.value = false
  try { localStorage.setItem(HIDDEN_KEY, '0') } catch { /* ignore */ }
  await nextTick()
  renderPos()
  scheduleIdle()
  ensureLookLoop()
}

/* ============ 其他 ============ */
const onKeydown = (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    dialogVisible.value = true
  }
}

const goTutor = () => {
  dialogVisible.value = false
  router.push('/learn/tutor')
}

const onResize = () => {
  clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => {
    updateSize()
    renderPos()
  }, 120)
}

onMounted(async () => {
  reduceMotion.value = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  try { hidden.value = localStorage.getItem(HIDDEN_KEY) === '1' } catch { hidden.value = false }
  updateSize()
  setDefaultPos()
  initialized.value = true
  // 预载所有帧，切换姿态 / 扇翅时无白闪
  Object.values(SRC).forEach((f) => {
    const imA = new Image(); imA.src = f.a
    const imB = new Image(); imB.src = f.b
  })
  await nextTick()
  renderPos()

  const readyPromise = router.isReady()
  const minPromise = new Promise((resolve) => {
    loadTimer = setTimeout(resolve, LOAD_MIN_MS)
  })
  await Promise.all([readyPromise, minPromise])
  await nextTick()
  phase.value = 'fading'
  setTimeout(() => {
    phase.value = 'done'
    renderPos()
    if (!hidden.value) {
      scheduleIdle()
      ensureLookLoop()
    }
  }, FADE_MS)

  window.addEventListener('pointermove', onGlobalPointerMove, { passive: true })
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  clearTimeout(loadTimer)
  clearTimeout(resizeTimer)
  cancelIdle()
  cancelSit()
  if (dragRaf) cancelAnimationFrame(applyDrag)
  if (lookRaf) cancelAnimationFrame(lookStep)
  window.removeEventListener('pointermove', onGlobalPointerMove)
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointerup', onDragUp)
  window.removeEventListener('resize', onResize)
})
</script>

<template>
  <!-- 初始加载层：居中吉祥物 + 淡出 -->
  <transition name="mascot-fade">
    <div v-if="!overlayHidden" class="mascot-overlay" :class="{ 'is-fading': phase === 'fading' }">
      <div class="mascot-overlay__inner">
        <div class="mascot-overlay__stage">
          <img :src="SRC.idle.a" alt="AI 伴学吉祥物" class="mascot-overlay__img" draggable="false" />
        </div>
        <p class="mascot-overlay__text">
          正在加载
          <span class="mascot-dots"><i /><i /><i /></span>
        </p>
      </div>
    </div>
  </transition>

  <!-- 常驻可拖拽浮标（外层定位 / 内层按钮 + 隐藏按钮） -->
  <transition name="mascot-fade">
    <div
      v-if="initialized && !hidden"
      ref="bubbleEl"
      class="mascot-wrap"
      :class="{ 'is-dragging': dragging }"
      :style="{ width: size + 'px', height: size + 'px' }"
    >
      <button
        type="button"
        class="mascot-bubble"
        role="button"
        aria-label="AI 伴学小智，点击打开帮助"
        @pointerdown="onPointerDown"
        @keydown="onKeydown"
      >
        <div ref="stageEl" class="mascot-stage">
          <div class="mascot-anim" :class="animClass" :key="animKey">
            <!-- frame A：翅膀平展（始终显示为底图） -->
            <img :src="poseFrames.a" alt="" class="mascot-img mascot-img--a" draggable="false" />
            <!-- frame B：翅膀上扬（交叉淡入实现扇翅） -->
            <img v-if="flapping" :src="poseFrames.b" alt="" class="mascot-img mascot-img--b" draggable="false" />
          </div>
        </div>
      </button>
      <button
        type="button"
        class="mascot-hide"
        title="隐藏小飞龙"
        aria-label="隐藏小飞龙"
        @click.stop="hideMascot"
      >
        <span aria-hidden="true">×</span>
      </button>
    </div>
  </transition>

  <!-- 隐藏后的唤醒标签：贴右边缘、约 1/3 高度 -->
  <transition name="mascot-fade">
    <button
      v-if="initialized && hidden"
      type="button"
      class="mascot-wake"
      aria-label="唤醒小飞龙"
      @click="wakeMascot"
    >
      <img :src="SRC.idle.a" alt="" class="mascot-wake__img" draggable="false" />
      <span class="mascot-wake__text">唤醒小飞龙</span>
    </button>
  </transition>

  <!-- 点击弹窗 -->
  <el-dialog
    v-model="dialogVisible"
    title="AI 伴学小智"
    width="360px"
    align-center
    :close-on-click-modal="true"
    class="mascot-dialog"
  >
    <div class="mascot-dialog__body">
      <img :src="SRC.idle.a" alt="" class="mascot-dialog__avatar" draggable="false" />
      <p class="mascot-dialog__text">有什么可以帮助的吗？</p>
    </div>
    <template #footer>
      <el-button @click="dialogVisible = false">知道了</el-button>
      <el-button type="primary" @click="goTutor">去问小智 →</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
/* ===== 加载层 ===== */
.mascot-overlay {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bio-bg, #f6f4ef);
  opacity: 1;
  transition: opacity 300ms var(--bio-ease, ease);
}
.mascot-overlay.is-fading {
  opacity: 0;
  pointer-events: none;
}
.mascot-overlay__inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20px;
}
.mascot-overlay__stage {
  position: relative;
  width: 168px;
  height: 168px;
  display: flex;
  align-items: center;
  justify-content: center;
  animation: mascot-float 2.6s ease-in-out infinite;
}
.mascot-overlay__img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.mascot-overlay__text {
  font-size: 14px;
  color: var(--bio-mist, #625b71);
  letter-spacing: 0.06em;
  display: flex;
  align-items: center;
  gap: 2px;
  margin: 0;
}
.mascot-dots i {
  display: inline-block;
  width: 5px;
  height: 5px;
  margin: 0 1px;
  border-radius: 50%;
  background: var(--bio-accent, #ffb84d);
  animation: mascot-dot-blink 1.2s infinite ease-in-out both;
}
.mascot-dots i:nth-child(2) { animation-delay: 0.2s; }
.mascot-dots i:nth-child(3) { animation-delay: 0.4s; }

/* ===== 浮标：外层定位（右侧 1/3 高），内层仅吉祥物本体，透明无边框 ===== */
.mascot-wrap {
  position: fixed;
  left: 0;
  top: 0;
  z-index: 1990;
  transition: transform 220ms var(--bio-ease, ease);
  will-change: transform;
  touch-action: none;
}
.mascot-wrap.is-dragging {
  transition: none;
}
.mascot-bubble {
  width: 100%;
  height: 100%;
  border: none;
  padding: 0;
  border-radius: 0;
  background: transparent;
  cursor: grab;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  outline: none;
}
.mascot-wrap.is-dragging .mascot-bubble {
  cursor: grabbing;
}
.mascot-bubble:focus-visible {
  outline: 3px solid var(--bio-accent-soft-strong, rgba(217, 119, 6, 0.18));
  outline-offset: 3px;
  border-radius: 24px;
}
.mascot-hide {
  position: absolute;
  top: -6px;
  right: -6px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--bio-line) 80%, transparent);
  border-radius: 999px;
  background: var(--bio-panel, #fff);
  color: var(--bio-mist, #5e7388);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transform: scale(0.85);
  transition: opacity 160ms ease, transform 160ms ease, color 160ms ease, border-color 160ms ease;
  box-shadow: 0 2px 8px rgba(20, 40, 52, 0.14);
}
.mascot-wrap:hover .mascot-hide,
.mascot-wrap:focus-within .mascot-hide,
.mascot-hide:focus-visible {
  opacity: 1;
  transform: scale(1);
}
.mascot-hide:hover {
  color: var(--bio-teal, #0e7c86);
  border-color: color-mix(in srgb, var(--bio-teal) 45%, transparent);
}
@media (hover: none) {
  .mascot-hide {
    opacity: 0.85;
    transform: none;
  }
}
/* 隐藏后的唤醒贴边标签 */
.mascot-wake {
  position: fixed;
  right: 0;
  top: 33.33vh;
  transform: translateY(-50%);
  z-index: 1990;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.2rem;
  padding: 0.35rem 0.3rem 0.5rem;
  border: 1px solid color-mix(in srgb, var(--bio-line) 90%, transparent);
  border-right: none;
  border-radius: 0.75rem 0 0 0.75rem;
  background: color-mix(in srgb, var(--bio-panel) 92%, transparent);
  color: var(--bio-mist, #5e7388);
  cursor: pointer;
  box-shadow: -4px 6px 16px rgba(20, 40, 52, 0.12);
  transition: transform 180ms ease, color 180ms ease, padding 180ms ease;
}
.mascot-wake:hover {
  color: var(--bio-teal, #0e7c86);
  padding-right: 0.45rem;
}
.mascot-wake:focus-visible {
  outline: 2px solid var(--bio-teal, #0e7c86);
  outline-offset: 2px;
}
.mascot-wake__img {
  width: 34px;
  height: 34px;
  object-fit: contain;
  display: block;
  pointer-events: none;
}
.mascot-wake__text {
  writing-mode: vertical-rl;
  text-orientation: upright;
  font-size: 11px;
  letter-spacing: 0.12em;
  line-height: 1;
  user-select: none;
}

/* stage：视线跟随（JS 直接写 transform）；hover 给一点悬浮反馈 */
.mascot-stage {
  width: 100%;
  height: 100%;
  will-change: transform;
}
.mascot-bubble:hover .mascot-img {
  filter: drop-shadow(0 4px 8px rgba(0, 0, 0, 0.16));
}

/* anim：姿态动画 + 4 款随机待机动画，transform 互不冲突地独立作用于本层 */
.mascot-anim {
  width: 100%;
  height: 100%;
  transform-origin: 50% 82%;
  will-change: transform;
}
.mascot-anim.pose-idle { animation: mascot-idle-float 3s ease-in-out infinite; }
.mascot-anim.pose-fly { animation: mascot-fly-bob 0.9s ease-in-out infinite; }
.mascot-anim.pose-sit { animation: mascot-sit-breath 1.5s ease-in-out infinite; }

.mascot-anim.anim-wiggle { animation: mascot-wiggle 1.2s ease-in-out; }
.mascot-anim.anim-bounce { animation: mascot-bounce 0.6s ease; }
.mascot-anim.anim-tilt { animation: mascot-tilt 1.6s ease-in-out; }
.mascot-anim.anim-blink { animation: mascot-blink-anim 0.45s ease; }

.mascot-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  pointer-events: none;
  transition: filter 180ms ease;
}
.mascot-img--a { opacity: 1; }
.mascot-img--b { opacity: 0; }

/* 扇翅：frame B（上扬帧）在 opacity 0↔1 之间交叉淡入 */
.mascot-anim.flap-idle .mascot-img--b { animation: mascot-flap-idle 1.8s ease-in-out infinite; }
.mascot-anim.flap-fly  .mascot-img--b { animation: mascot-flap-fly  0.4s ease-in-out infinite; }

/* ===== 对话框 ===== */
.mascot-dialog__body {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 8px 0 4px;
}
.mascot-dialog__avatar {
  width: 100px;
  height: 100px;
  object-fit: contain;
  border-radius: 22px;
  display: block;
  box-shadow: var(--bio-shadow);
  animation: mascot-dialog-pop 280ms cubic-bezier(0.34, 1.56, 0.64, 1) both;
}
.mascot-dialog__text {
  font-size: 15px;
  color: var(--bio-paper, #1b1b1f);
  font-weight: 600;
  margin: 0;
}

/* ===== 关键帧 ===== */
@keyframes mascot-float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-9px); }
}
@keyframes mascot-idle-float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-4px); }
}
@keyframes mascot-fly-bob {
  0%, 100% { transform: translateY(0) rotate(-2deg); }
  50% { transform: translateY(-6px) rotate(2deg); }
}
@keyframes mascot-sit-breath {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.025); }
}
@keyframes mascot-wiggle {
  0%, 100% { transform: rotate(0); }
  25% { transform: rotate(-4deg); }
  75% { transform: rotate(4deg); }
}
@keyframes mascot-bounce {
  0% { transform: translateY(0) scale(1); }
  40% { transform: translateY(-8px) scale(1.04); }
  100% { transform: translateY(0) scale(1); }
}
@keyframes mascot-tilt {
  0%, 100% { transform: rotate(0); }
  50% { transform: rotate(-6deg); }
}
@keyframes mascot-blink-anim {
  0%, 100% { transform: scaleY(1); }
  45% { transform: scaleY(0.9); }
}
/* 扇翅关键帧：frame B opacity 在 0↔1 间交叉淡入（慢/快两档） */
@keyframes mascot-flap-idle {
  0%, 100% { opacity: 0; }
  15% { opacity: 1; }
  30% { opacity: 0; }
}
@keyframes mascot-flap-fly {
  0%, 100% { opacity: 0; }
  50% { opacity: 1; }
}
@keyframes mascot-dot-blink {
  0%, 80%, 100% { opacity: 0.3; transform: scale(0.8); }
  40% { opacity: 1; transform: scale(1); }
}
@keyframes mascot-dialog-pop {
  from { transform: scale(0.6); opacity: 0; }
  to { transform: scale(1); opacity: 1; }
}

/* 减少动效：关闭循环动画（含扇翅），保留必要过渡 */
@media (prefers-reduced-motion: reduce) {
  .mascot-overlay__stage,
  .mascot-anim,
  .mascot-anim .mascot-img--b,
  .mascot-dots i {
    animation: none !important;
  }
  /* 关闭扇翅后只显示平展帧 */
  .mascot-anim .mascot-img--b {
    opacity: 0 !important;
  }
  .mascot-overlay,
  .mascot-bubble {
    transition: opacity 150ms ease;
  }
}
</style>
