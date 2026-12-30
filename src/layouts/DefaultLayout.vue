<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowRight, Coin, Expand, Fold, Moon, MoreFilled, Sunny, User } from '@element-plus/icons-vue'
import BrandLogo from '@/components/common/BrandLogo.vue'
import SmartIcon from '@/components/common/SmartIcon.vue'
import ThemeFab from '@/components/common/ThemeFab.vue'
import UserAvatar from '@/components/common/UserAvatar.vue'
import { useAuth } from '@/composables/useAuth'
import { usePermission } from '@/composables/usePermission'
import { usePoints } from '@/composables/usePoints'
import { useTheme } from '@/composables/useTheme'
import { NAV_LABELS, PRODUCT_NAME } from '@/types/labels'
import { peerName } from '@/utils/format'

const SIDEBAR_KEY = 'bio-sidebar'
const route = useRoute()
const router = useRouter()
const { profile, logout, isGuest } = useAuth()
const { isTeacher, isStudent } = usePermission()
const { isDark, toggleTheme } = useTheme()
const { levelInfo, levelLabel, points, refreshPoints } = usePoints()

const drawer = ref(false)
const userCollapsed = ref(localStorage.getItem(SIDEBAR_KEY) === '1')
/** 学生端学习中心首页：沉浸式全出血首屏，顶栏叠在图上透明显示 */
const isStudentHome = computed(() => isStudent.value && route.path === '/learn/home')
const homeScrolled = ref(false)
let homeScrollEl = null
const onHomeScroll = () => {
  homeScrolled.value = (homeScrollEl?.scrollTop || 0) > 28
}
/** AI 助教页默认收起；用户可临时展开（仅教师侧栏） */
const tutorPinnedOpen = ref(false)
const forceCollapse = computed(() => route.path.startsWith('/learn/tutor') && !tutorPinnedOpen.value)
const sidebarCollapsed = computed(() => forceCollapse.value || (!route.path.startsWith('/learn/tutor') && userCollapsed.value))

const navItems = computed(() => {
  if (isTeacher.value) {
    return [
      { to: '/learn/admin?tab=insights', label: NAV_LABELS.admin, icon: 'admin' },
      { to: '/', label: NAV_LABELS.planet, icon: 'planet' },
      { to: '/learn/cases', label: NAV_LABELS.teacherCases, icon: 'cases' },
      { to: '/learn/tutor', label: 'AI助教', icon: 'tutor' },
      { to: '/learn/design', label: NAV_LABELS.design, icon: 'design' },
      { to: '/learn/path', label: NAV_LABELS.teacherPath, icon: 'path' },
      { to: '/learn/profile', label: NAV_LABELS.profile, icon: 'profile' },
    ]
  }
  if (isGuest.value) {
    return [
      { to: '/', label: NAV_LABELS.planet, icon: 'planet' },
      { to: '/learn/tutor', label: 'AI助教', icon: 'tutor' },
      { to: '/learn/cases', label: NAV_LABELS.cases, icon: 'cases' },
    ]
  }
  // 商城与智慧档案由主导航和头像点击菜单访问
  return [
    { to: '/', label: NAV_LABELS.planet, icon: 'planet' },
    { to: '/learn/home', label: NAV_LABELS.learnCenter, icon: 'home' },
    { to: '/learn/tutor', label: 'AI助教', icon: 'tutor' },
    { to: '/learn/cases', label: NAV_LABELS.cases, icon: 'cases' },
    { to: '/learn/quiz', label: NAV_LABELS.quiz, icon: 'quiz' },
    { to: '/learn/design', label: NAV_LABELS.design, icon: 'design' },
    { to: '/learn/path', label: NAV_LABELS.path, icon: 'path' },
  ]
})

const headerDisplayName = computed(() => {
  if (isGuest.value) return '游客'
  return isStudent.value ? peerName(profile.value?.name) : profile.value?.name || ''
})

/** 顶栏品牌名：将「智能学习平台」简称为「智学平台」 */
const headerBrandName = PRODUCT_NAME.replace('智能学习平台', '智学平台')

const onAvatarCommand = async (cmd) => {
  if (cmd === 'rewards') await go('/learn/rewards')
  if (cmd === 'profile') await go('/learn/profile')
}

const pathOnly = (to) => String(to || '').split('?')[0]

const isNavActive = (to) => {
  const path = pathOnly(to)
  if (path === '/') return route.path === '/'
  return route.path.startsWith(path)
}

const closeDrawer = () => {
  drawer.value = false
}

const go = async (to) => {
  closeDrawer()
  if (route.fullPath !== to) await router.push(to)
}

const toggleSidebar = () => {
  if (route.path.startsWith('/learn/tutor')) {
    tutorPinnedOpen.value = !tutorPinnedOpen.value
    return
  }
  userCollapsed.value = !userCollapsed.value
  localStorage.setItem(SIDEBAR_KEY, userCollapsed.value ? '1' : '0')
}

watch(
  () => route.path,
  (path, prev) => {
    if (path.startsWith('/learn/tutor')) {
      tutorPinnedOpen.value = false
    } else if (prev?.startsWith('/learn/tutor')) {
      tutorPinnedOpen.value = false
    }
  },
)

/** 导航溢出折叠：放不下时收进「⋯」下拉 */
const NAV_GAP = 5.6
const navWrapEl = ref(null)
const navMeasureEl = ref(null)
const visibleCount = ref(99)
const visibleNavItems = computed(() => navItems.value.slice(0, visibleCount.value))
const overflowNavItems = computed(() => navItems.value.slice(visibleCount.value))
let navRaf = 0
let navRO = null

const updateVisibleNavCount = () => {
  const wrap = navWrapEl.value
  const measure = navMeasureEl.value
  if (!wrap || !measure) return
  const avail = wrap.clientWidth
  if (avail <= 0) return
  const widths = Array.from(measure.querySelectorAll('[data-nav-item]'), (el) => el.getBoundingClientRect().width)
  const moreEl = measure.querySelector('[data-nav-more]')
  const moreW = moreEl ? moreEl.getBoundingClientRect().width : 28
  const n = widths.length
  let used = 0
  let count = 0
  for (let i = 0; i < n; i++) {
    const next = used + (count ? NAV_GAP : 0) + widths[i]
    const reserve = i < n - 1 ? NAV_GAP + moreW : 0
    if (next + reserve <= avail + 0.5) {
      used = next
      count++
    } else {
      break
    }
  }
  visibleCount.value = count
}

const scheduleNavMeasure = () => {
  cancelAnimationFrame(navRaf)
  navRaf = requestAnimationFrame(updateVisibleNavCount)
}

watch(navWrapEl, (el, prev) => {
  if (prev && navRO) navRO.unobserve(prev)
  if (el && typeof ResizeObserver !== 'undefined') {
    navRO = navRO || new ResizeObserver(scheduleNavMeasure)
    navRO.observe(el)
  }
  if (el) nextTick(scheduleNavMeasure)
})
watch([isStudent, navItems], () => nextTick(scheduleNavMeasure))

onMounted(() => {
  if (isStudent.value && !isGuest.value) refreshPoints()
  window.addEventListener('resize', scheduleNavMeasure)
  document.fonts?.ready?.then(scheduleNavMeasure).catch(() => {})
  homeScrollEl = document.querySelector('[data-scroll-root]')
  homeScrollEl?.addEventListener('scroll', onHomeScroll, { passive: true })
})

onUnmounted(() => {
  window.removeEventListener('resize', scheduleNavMeasure)
  homeScrollEl?.removeEventListener('scroll', onHomeScroll)
  if (navRO) navRO.disconnect()
  cancelAnimationFrame(navRaf)
})

watch(
  () => route.path,
  () => {
    if (!homeScrollEl) homeScrollEl = document.querySelector('[data-scroll-root]')
    onHomeScroll()
  },
)

</script>

<template>
  <div class="flex min-h-screen flex-col text-paper" :class="{ 'student-shell': isStudent, 'student-cinema-home': isStudentHome }">
    <!-- 教师：原顶栏；学生：顶栏含水平导航 + 积分 -->
    <header class="app-header sticky top-0 z-30 border-b border-[color:var(--bio-line)]" :class="{ 'app-header--cinema': isStudentHome && !homeScrolled, 'app-header--cinema-scrolled': isStudentHome && homeScrolled }">
      <div
        class="header-bar mx-auto flex max-w-[1440px] items-center gap-3 px-3 md:px-5"
        :class="isStudent ? 'h-14' : 'h-14 justify-between'"
      >
        <div class="flex min-w-0 shrink-0 items-center gap-2.5">
          <template v-if="isTeacher">
            <button
              type="button"
              class="nav-link !hidden !p-2 lg:!inline-flex"
              :aria-label="sidebarCollapsed ? '展开侧栏' : '收起侧栏'"
              @click="toggleSidebar"
            >
              <el-icon :size="18"><component :is="sidebarCollapsed ? Expand : Fold" /></el-icon>
            </button>
          </template>
          <button
            type="button"
            class="nav-link !p-2"
            :class="isStudent ? 'lg:!hidden' : 'lg:!hidden'"
            aria-label="打开菜单"
            @click="drawer = true"
          >
            <el-icon :size="20"><Expand /></el-icon>
          </button>
          <BrandLogo size="xl" />
          <div class="min-w-0 leading-none">
            <p class="m-0 truncate text-sm font-semibold leading-[1.15] tracking-wide md:text-[0.95rem]">{{ headerBrandName }}</p>
          </div>
        </div>

        <!-- 学生桌面导航：放得下的直接展示，放不下的收进「⋯」下拉 -->
        <nav
          v-if="isStudent"
          ref="navWrapEl"
          class="student-top-nav ml-2 hidden min-w-0 flex-1 items-center lg:flex"
          aria-label="学生导航"
        >
          <router-link
            v-for="item in visibleNavItems"
            :key="item.to"
            :to="item.to"
            class="student-nav-item"
            :class="{ active: isNavActive(item.to) }"
          >
            <SmartIcon :name="item.icon" :size="18" />
            <span>{{ item.label }}</span>
          </router-link>

          <el-dropdown
            v-if="overflowNavItems.length"
            trigger="click"
            placement="bottom-end"
            popper-class="nav-more-popper"
            @command="go"
          >
            <button
              type="button"
              class="nav-more"
              :class="{ 'is-active': overflowNavItems.some((i) => isNavActive(i.to)) }"
              :aria-label="`更多功能，还有 ${overflowNavItems.length} 项`"
              :title="`更多功能（${overflowNavItems.length}）`"
            >
              <el-icon :size="18"><MoreFilled /></el-icon>
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item
                  v-for="item in overflowNavItems"
                  :key="`more-${item.to}`"
                  :command="item.to"
                  class="nav-more-item"
                  :class="{ 'is-current': isNavActive(item.to) }"
                >
                  <SmartIcon :name="item.icon" :size="16" />
                  <span>{{ item.label }}</span>
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </nav>

        <div
          v-if="isStudent"
          class="hidden shrink-0 lg:block"
        >
          <router-link
            to="/learn/rewards"
            class="nav-shop-link flex items-center gap-1.5 rounded-full px-2 py-1.5 text-sm font-medium text-paper transition-colors hover:bg-accent/10 hover:text-accent xl:gap-2 xl:px-3"
            :data-tip="isGuest ? '登录后可兑换积分好礼' : `当前积分 ${points} 分 · 点击前往商城兑换`"
            :class="{ 'bg-accent/10 text-accent': route.path.startsWith('/learn/rewards') }"
            :title="`${NAV_LABELS.rewards}可购买AI服务`"
            :aria-label="isGuest ? `${NAV_LABELS.rewards}，登录后可兑换` : `${NAV_LABELS.rewards}，当前${points}积分`"
          >
            <span class="nav-coin" aria-hidden="true"><el-icon :size="16"><Coin /></el-icon></span>
            <span>{{ NAV_LABELS.rewards }}</span>
            <span
              v-if="!isGuest"
              class="hidden rounded-full bg-accent/10 px-2 py-0.5 text-xs font-semibold text-accent 2xl:inline-flex"
            >
              {{ points }}
            </span>
          </router-link>
        </div>

        <div class="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
          <!-- 学生：等级 | 头像 | 姓名；点击头像可打开商城 / 智慧档案 -->
          <template v-if="isStudent">
            <template v-if="isGuest">
              <div class="flex items-center gap-2 sm:gap-2.5">
                <UserAvatar :avatar="null" :name="'游客'" :student="true" :size="32" />
                <span class="inline text-sm font-medium">游客</span>
                <button
                  type="button"
                  class="nav-login-btn"
                  @click="logout()"
                >
                  登录
                </button>
              </div>
            </template>
            <el-dropdown
              v-else
              trigger="click"
              placement="bottom-end"
              popper-class="avatar-menu-popper"
              @command="onAvatarCommand"
            >
              <button
                type="button"
                class="nav-user"
                aria-label="个人菜单"
              >
                <UserAvatar :avatar="profile?.avatar" :name="profile?.name" :student="isStudent" :size="32" />
                <span class="max-w-[100px] truncate text-sm font-medium">
                  {{ headerDisplayName }}
                </span>
              </button>
              <template #dropdown>
                <el-dropdown-menu class="avatar-menu">
                  <li class="avatar-menu__head">
                    <UserAvatar :avatar="profile?.avatar" :name="profile?.name" :student="isStudent" :size="36" />
                    <div class="avatar-menu__who">
                      <div class="avatar-menu__name">
                        <span class="truncate">{{ headerDisplayName }}</span>
                        <span class="avatar-menu__role">学生</span>
                      </div>
                      <span class="avatar-menu__badge">
                        <svg class="avatar-menu__gem" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                          <path d="M8 1.3 12.8 5.2 8 14.7 3.2 5.2z" />
                        </svg>
                        {{ levelInfo.tier }} <b>{{ levelInfo.subLevel }}级</b>
                      </span>
                    </div>
                  </li>
                  <li class="avatar-menu__progress">
                    <div
                      class="avatar-menu__bar"
                      :class="{ 'is-max': levelInfo.isMax }"
                      role="progressbar"
                      :aria-label="`等级进度：${levelInfo.label}`"
                      aria-valuemin="0"
                      aria-valuemax="100"
                      :aria-valuenow="Math.round(levelInfo.progress)"
                    >
                      <i :style="{ width: `${levelInfo.progress}%` }" />
                    </div>
                    <p class="avatar-menu__hint">
                      <template v-if="levelInfo.isMax">已达最高等级</template>
                      <template v-else>距 {{ levelInfo.nextLabel }} 还差 <b>{{ levelInfo.toNext }}</b> 积分</template>
                    </p>
                  </li>
                  <li class="avatar-menu__sep" role="separator" />
                  <el-dropdown-item command="rewards" class="avatar-menu__item">
                    <span class="avatar-menu__ico coin" aria-hidden="true">¥</span>
                    <span class="avatar-menu__label">{{ NAV_LABELS.rewards }} &amp; 积分（<em>{{ points }}</em>）</span>
                    <el-icon class="avatar-menu__chev" :size="13"><ArrowRight /></el-icon>
                  </el-dropdown-item>
                  <el-dropdown-item command="profile" class="avatar-menu__item">
                    <span class="avatar-menu__ico plain" aria-hidden="true">
                      <el-icon :size="15"><User /></el-icon>
                    </span>
                    <span class="avatar-menu__label">{{ NAV_LABELS.profile }}</span>
                    <el-icon class="avatar-menu__chev" :size="13"><ArrowRight /></el-icon>
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </template>
          <div v-else class="flex items-center gap-2.5">
            <UserAvatar :avatar="profile?.avatar" :name="profile?.name" :size="36" />
            <div class="hidden leading-tight sm:block">
              <p class="max-w-[120px] truncate text-sm font-medium">{{ headerDisplayName }}</p>
              <span class="inline-flex rounded-md bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                教师端
              </span>
            </div>
            <span class="inline-flex rounded-md bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent sm:hidden">
              教师
            </span>
          </div>
          <!-- 教师保留顶栏主题；学生用浮标 -->
          <button
            v-if="isTeacher"
            type="button"
            class="theme-toggle flex items-center gap-1 text-sm"
            :aria-label="isDark ? '切换浅色' : '切换深色'"
            @click="toggleTheme"
          >
            <el-icon><component :is="isDark ? Sunny : Moon" /></el-icon>
            <span class="hidden md:inline">{{ isDark ? '浅色' : '深色' }}</span>
          </button>
          <el-button v-if="!isGuest" class="btn-logout" plain size="small" @click="logout()">
            退出
          </el-button>
        </div>
      </div>
    </header>

    <!-- 隐藏测量层：仅供计算导航溢出，不参与布局与朗读 -->
    <div v-if="isStudent" ref="navMeasureEl" class="student-nav-measure" aria-hidden="true">
      <span v-for="item in navItems" :key="`m-${item.to}`" data-nav-item class="student-nav-item">
        <SmartIcon :name="item.icon" :size="18" />
        <span>{{ item.label }}</span>
      </span>
      <span data-nav-more class="nav-more">
        <el-icon :size="18"><MoreFilled /></el-icon>
      </span>
    </div>

    <div class="layout-body mx-auto flex min-h-0 w-full max-w-[1440px] flex-1">
      <!-- 仅教师：可折叠侧栏 -->
      <aside
        v-if="isTeacher"
        class="sticky top-14 hidden h-[calc(100vh-3.5rem)] shrink-0 flex-col border-r border-[color:var(--bio-line)] bg-panel/90 py-4 backdrop-blur transition-[width] duration-200 lg:flex"
        :class="sidebarCollapsed ? 'w-[68px] px-2' : 'w-60 px-3'"
      >
        <nav class="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overflow-x-hidden">
          <router-link
            v-for="item in navItems"
            :key="item.to"
            :to="item.to"
            class="nav-link"
            :class="{ active: isNavActive(item.to), '!justify-center !px-2': sidebarCollapsed }"
            :title="item.label"
          >
            <SmartIcon :name="item.icon" :size="18" />
            <span v-if="!sidebarCollapsed">{{ item.label }}</span>
          </router-link>
        </nav>
      </aside>

      <div class="flex min-w-0 flex-1 flex-col">
        <main data-scroll-root class="layout-main min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-6 lg:px-8">
          <router-view v-slot="{ Component }">
            <transition name="fade" mode="out-in">
              <component :is="Component" />
            </transition>
          </router-view>
        </main>
      </div>
    </div>

    <ThemeFab v-if="isStudent" />

    <el-drawer v-model="drawer" direction="ltr" size="78%" title="导航" class="bio-drawer">
      <nav class="flex flex-col gap-1">
        <button
          v-for="item in navItems"
          :key="item.to"
          type="button"
          class="nav-link w-full text-left"
          :class="{ active: isNavActive(item.to) }"
          @click="go(item.to)"
        >
          <SmartIcon :name="item.icon" :size="18" />
          <span>{{ item.label }}</span>
        </button>
      </nav>
      <div v-if="isStudent" class="mt-4 border-t border-[color:var(--bio-line)] pt-4 text-sm">
        <button
          type="button"
          class="nav-link w-full justify-between"
          :class="{ active: route.path.startsWith('/learn/rewards') }"
          @click="go('/learn/rewards')"
        >
          <span class="flex items-center gap-2">
            <span class="nav-coin" aria-hidden="true"><el-icon :size="15"><Coin /></el-icon></span>
            <span>{{ NAV_LABELS.rewards }}</span>
          </span>
          <span
            v-if="!isGuest"
            class="rounded-full bg-teal/10 px-2 py-0.5 text-xs font-semibold text-teal"
          >
            {{ points }}
          </span>
          <span v-else class="text-xs text-mist">登录后可兑换</span>
        </button>
        <template v-if="!isGuest">
          <p class="text-mist">
            当前等级 <span class="font-semibold text-teal">{{ levelLabel }}</span>
          </p>
          <p class="mt-1 text-xs text-mist">每日领积分请到「智能学习路径」</p>
        </template>
      </div>
    </el-drawer>
  </div>
</template>
