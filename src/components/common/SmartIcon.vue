<script setup>
import { computed } from 'vue'
import iconHome from '@/assets/icons/icon-home.svg?raw'
import iconTutor from '@/assets/icons/icon-tutor.svg?raw'
import iconCases from '@/assets/icons/icon-cases.svg?raw'
import iconQuiz from '@/assets/icons/icon-quiz.svg?raw'
import iconDesign from '@/assets/icons/icon-design.svg?raw'
import iconPath from '@/assets/icons/icon-path.svg?raw'
import iconProfile from '@/assets/icons/icon-profile.svg?raw'
import iconAdmin from '@/assets/icons/icon-admin.svg?raw'
import iconPlanet from '@/assets/icons/icon-planet.svg?raw'

const props = defineProps({
  name: { type: String, required: true },
  size: { type: [Number, String], default: 18 },
})

const rawMap = {
  home: iconHome,
  tutor: iconTutor,
  cases: iconCases,
  quiz: iconQuiz,
  design: iconDesign,
  path: iconPath,
  profile: iconProfile,
  admin: iconAdmin,
  planet: iconPlanet,
}

/**
 * 外链 SVG 用 <img> 加载时内部 currentColor 不继承父级且带硬编码彩色（深色顶栏下发黑/杂色）；
 * 内联后把彩色统一收敛为 currentColor（保留 fill="none" 镂空），随文字色保持一致。
 */
const toMonoSvg = (raw) =>
  String(raw || '')
    .replace(/<svg\b([^>]*)>/, '<svg$1 width="100%" height="100%">')
    .replace(/(fill|stroke)="(?!none")#[0-9a-fA-F]{3,8}"/g, '$1="currentColor"')

const svgHtml = computed(() => toMonoSvg(rawMap[props.name] || iconHome))
</script>

<template>
  <span class="smart-icon" :style="{ width: `${size}px`, height: `${size}px` }" aria-hidden="true" v-html="svgHtml"></span>
</template>

<style scoped>
.smart-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: inherit;
  vertical-align: middle;
}
.smart-icon :deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
