<script setup>
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import KnowledgeGlobe3D from '@/components/three/KnowledgeGlobe3D.vue'
import { PRODUCT_NAME } from '@/types/labels'
import { PLANET_GROUPS, PLANET_CORE } from '@/data/planetNodes'
import { useAuth } from '@/composables/useAuth'
import { peerName } from '@/utils/format'

/**
 * 知识星球：网站首页，独立全屏沉浸式 3D 页面。
 * 球体场景与交互由 KnowledgeGlobe3D 负责，本页承载 HUD、登录/学习中心入口与节点详情面板。
 */
const router = useRouter()
const { profile, isGuest } = useAuth()
const selected = ref(null)
const globeRef = ref(null)
const groups = Object.values(PLANET_GROUPS)

/** 真实登录用户（非游客） */
const isLoggedIn = computed(() => Boolean(profile.value && !isGuest.value))
const displayName = computed(() => {
  if (!profile.value) return ''
  if (isGuest.value) return '游客'
  return profile.value.role === 'student' ? peerName(profile.value.name) : profile.value.name || ''
})

const onSelect = (node) => {
  selected.value = node
}

const onClear = () => {
  selected.value = null
}

const close = () => {
  selected.value = null
  globeRef.value?.clearSelection()
}

const goLogin = () => {
  router.push('/login')
}

const goLearn = () => {
  router.push('/learn/home')
}

const enterTutor = () => {
  router.push('/learn/tutor')
}
</script>

<template>
  <div class="planet-shell">
    <KnowledgeGlobe3D ref="globeRef" @select="onSelect" @clear="onClear" @enter-core="enterTutor" />

    <!-- 顶部 HUD -->
    <header class="planet-hud">
      <div class="planet-hud__brand">
        <span class="planet-hud__logo" aria-hidden="true">◉</span>
        <span class="planet-hud__title">{{ PRODUCT_NAME }} · 知识星球</span>
      </div>
      <div class="planet-hud__actions">
        <template v-if="!isLoggedIn">
          <span class="planet-hud__user">{{ displayName || '游客' }}</span>
          <button type="button" class="planet-hud__login" @click="goLogin">登录</button>
        </template>
        <template v-else>
          <span class="planet-hud__user">{{ displayName }}</span>
          <button type="button" class="planet-hud__btn planet-hud__btn--primary" @click="goLearn">学习中心</button>
        </template>
      </div>
    </header>

    <!-- 底部操作提示 -->
    <div class="planet-tip" aria-hidden="true">
      <span>拖拽旋转</span>
      <span class="planet-tip__sep">·</span>
      <span>滚轮缩放</span>
      <span class="planet-tip__sep">·</span>
      <span>点击节点查看详情</span>
      <span class="planet-tip__sep">·</span>
      <span>双击或长按 3 秒内核进入 AI 助教</span>
    </div>

    <!-- 色彩图例 -->
    <div class="planet-legend" aria-hidden="true">
      <div class="planet-legend__item planet-legend__item--core">
        <span class="planet-legend__dot" :style="{ background: PLANET_CORE.color, boxShadow: `0 0 8px ${PLANET_CORE.color}` }"></span>
        <span class="planet-legend__name">{{ PLANET_CORE.label }}</span>
      </div>
      <div v-for="g in groups" :key="g.key" class="planet-legend__item">
        <span class="planet-legend__dot" :style="{ background: g.color, boxShadow: `0 0 8px ${g.color}` }"></span>
        <span class="planet-legend__name">{{ g.label }}</span>
      </div>
    </div>

    <!-- 详情面板 -->
    <transition name="pg-panel">
      <aside v-if="selected" class="planet-detail" role="dialog" aria-label="知识节点详情">
        <button type="button" class="planet-detail__close" aria-label="关闭" @click="close">×</button>
        <p class="planet-detail__kind">{{ selected.kind === 'main' ? '知识领域' : '知识点' }}</p>
        <h2 class="planet-detail__title">{{ selected.label }}</h2>
        <p class="planet-detail__summary">{{ selected.summary }}</p>
        <ul class="planet-detail__points">
          <li v-for="p in selected.points" :key="p">{{ p }}</li>
        </ul>
        <p class="planet-detail__hint">点击空白处或按 Esc 返回全景</p>
      </aside>
    </transition>
  </div>
</template>

<style scoped>
.planet-shell {
  position: fixed;
  inset: 0;
  background: #04070d;
  color: #cfe9f5;
  font-family: 'Inter', 'PingFang SC', sans-serif;
  overflow: hidden;
}
.planet-hud {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  pointer-events: none;
}
.planet-hud__actions {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 10px;
}
.planet-hud__user {
  font-size: 13px;
  color: #cfe9f5;
  opacity: 0.92;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.4);
}
.planet-hud__login {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 2.5rem;
  padding: 0 1.35rem;
  border: 0;
  border-radius: 999px;
  font-size: 1rem;
  font-weight: 600;
  letter-spacing: 0.03em;
  color: #063c44;
  cursor: pointer;
  background: linear-gradient(160deg, #a8e6ec 0%, #7ad0da 100%);
  box-shadow:
    0 3px 12px rgba(14, 124, 134, 0.24),
    inset 0 0 0 1px rgba(255, 255, 255, 0.55);
  transition: color 0.18s ease, box-shadow 0.18s ease, transform 0.12s ease;
}
.planet-hud__login::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  background: linear-gradient(135deg, #0e7c86 0%, #095c65 100%);
  opacity: 0;
  transition: opacity 0.18s ease;
}
.planet-hud__login:hover {
  color: #fff;
  box-shadow:
    0 5px 16px rgba(14, 124, 134, 0.4),
    inset 0 0 0 1px rgba(255, 255, 255, 0.14);
}
.planet-hud__login:hover::before {
  opacity: 1;
}
.planet-hud__login:active {
  transform: translateY(1px);
}
.planet-hud__login:focus-visible {
  outline: 2px solid rgba(127, 231, 255, 0.7);
  outline-offset: 2px;
}
.planet-hud__btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  border-radius: 999px;
  border: 1px solid rgba(127, 231, 255, 0.22);
  background: rgba(8, 20, 30, 0.5);
  color: #cfe9f5;
  font-size: 13px;
  cursor: pointer;
  backdrop-filter: blur(8px);
  transition: all 0.2s ease;
}
.planet-hud__btn:hover {
  border-color: rgba(127, 231, 255, 0.5);
  background: rgba(20, 52, 68, 0.7);
}
.planet-hud__btn--primary {
  background: rgba(78, 190, 210, 0.18);
  border-color: rgba(78, 190, 210, 0.45);
  color: #dff4f7;
}
.planet-hud__btn--primary:hover {
  background: rgba(78, 190, 210, 0.32);
}
.planet-hud__brand {
  display: flex;
  align-items: center;
  gap: 10px;
}
.planet-hud__logo {
  font-size: 20px;
  color: #4ebed2;
  text-shadow: 0 0 12px rgba(78, 190, 210, 0.7);
}
.planet-hud__title {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: #e8f4f5;
}
.planet-tip {
  position: absolute;
  left: 50%;
  bottom: 20px;
  transform: translateX(-50%);
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  border-radius: 999px;
  border: 1px solid rgba(127, 231, 255, 0.16);
  background: rgba(8, 20, 30, 0.45);
  font-size: 12px;
  color: #8fb6c8;
  backdrop-filter: blur(8px);
  pointer-events: none;
  white-space: nowrap;
}
.planet-tip__sep {
  opacity: 0.5;
}
.planet-legend {
  position: absolute;
  left: 20px;
  bottom: 20px;
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid rgba(127, 231, 255, 0.16);
  background: rgba(8, 20, 30, 0.45);
  backdrop-filter: blur(8px);
  pointer-events: none;
}
.planet-legend__item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: #8fb6c8;
}
.planet-legend__item--core .planet-legend__name {
  color: #f0d9a0;
}
.planet-legend__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}
.planet-detail {
  position: absolute;
  top: 72px;
  right: 20px;
  z-index: 12;
  width: 320px;
  max-width: calc(100vw - 40px);
  padding: 22px;
  border-radius: 16px;
  border: 1px solid rgba(127, 231, 255, 0.22);
  background: linear-gradient(160deg, rgba(12, 30, 42, 0.9), rgba(5, 14, 22, 0.92));
  color: #cfe9f5;
  box-shadow: 0 16px 50px rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(14px);
}
.planet-detail__close {
  position: absolute;
  top: 12px;
  right: 12px;
  width: 30px;
  height: 30px;
  border: none;
  border-radius: 50%;
  background: rgba(127, 231, 255, 0.12);
  color: #cfe9f5;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.2s ease;
}
.planet-detail__close:hover {
  background: rgba(127, 231, 255, 0.25);
}
.planet-detail__kind {
  margin: 0 0 6px;
  font-size: 11px;
  letter-spacing: 0.18em;
  color: #4ebed2;
  text-transform: uppercase;
}
.planet-detail__title {
  margin: 0 0 10px;
  font-size: 22px;
  font-weight: 700;
  color: #e8f4f5;
}
.planet-detail__summary {
  margin: 0 0 16px;
  font-size: 13px;
  line-height: 1.7;
  color: #9fc4d6;
}
.planet-detail__points {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.planet-detail__points li {
  position: relative;
  padding-left: 16px;
  font-size: 13px;
  color: #cfe9f5;
}
.planet-detail__points li::before {
  content: '';
  position: absolute;
  left: 0;
  top: 7px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #4ebed2;
  box-shadow: 0 0 8px rgba(78, 190, 210, 0.8);
}
.planet-detail__hint {
  margin: 18px 0 0;
  padding-top: 14px;
  border-top: 1px solid rgba(127, 231, 255, 0.12);
  font-size: 11px;
  color: #6f9ab0;
}
.pg-panel-enter-active,
.pg-panel-leave-active {
  transition: opacity 0.22s ease, transform 0.22s ease;
}
.pg-panel-enter-from,
.pg-panel-leave-to {
  opacity: 0;
  transform: translateX(12px);
}
@media (max-width: 767px) {
  .planet-hud {
    padding: 12px 14px;
  }
  .planet-hud__title {
    font-size: 13px;
  }
  .planet-tip {
    bottom: 14px;
    font-size: 11px;
    gap: 6px;
    padding: 6px 12px;
  }
  .planet-detail {
    top: auto;
    right: 0;
    left: 0;
    bottom: 0;
    width: auto;
    max-width: none;
    border-radius: 18px 18px 0 0;
    padding: 20px 20px calc(20px + env(safe-area-inset-bottom));
  }
  .pg-panel-enter-from,
  .pg-panel-leave-to {
    transform: translateY(100%);
  }
}
@media (max-width: 480px) {
  .planet-legend {
    display: none;
  }
}
</style>
