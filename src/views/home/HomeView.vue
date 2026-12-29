<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { fetchCases } from '@/api/case'
import { fetchCourses } from '@/api/course'
import { fetchRecords } from '@/api/record'
import { fetchQuizAttempts } from '@/api/quiz'
import { fetchKnowledgeWeakness } from '@/api/analytics'
import { fetchUser, fetchUsers } from '@/api/user'
import CaseCard from '@/components/business/CaseCard.vue'
import StudyChart from '@/components/business/StudyChart.vue'
import HeroMedia from '@/components/common/HeroMedia.vue'
import SmartIcon from '@/components/common/SmartIcon.vue'
import StateView from '@/components/common/StateView.vue'
import { useAuth } from '@/composables/useAuth'
import { usePermission } from '@/composables/usePermission'
import { useTheme } from '@/composables/useTheme'
import { useUserStore } from '@/stores/user'
import { PAGE_TITLES, SHORTCUT_COPY } from '@/types/labels'
import { formatDay, peerName, sumMinutes } from '@/utils/format'
import patternUrl from '@/assets/illustrations/pattern-honeycomb.svg'
import heroBiomech from '@/assets/illustrations/hero-biomech.svg'

const route = useRoute()
const { profile } = useAuth()
const userStore = useUserStore()
const { isTeacher, isStudent, isRealStudent, isGuest } = usePermission()
const { theme } = useTheme()

const loading = ref(true)
const error = ref('')
const cases = ref([])
const courses = ref([])
const students = ref([])
const rankingPeriod = ref('today')
const dailyGoalMinutes = ref(90)
const caseRecords = ref([])
const quizAttempts = ref([])
const weaknessList = ref([])

const CINEMA_COPY = [
  {
    title: '用生物机理，<em>做可校核的机械创新</em>',
    sub: '3D 知识星球、可交互爆炸图与多模态 AI 助教，把仿生结构从「看见」带到「拆开看、问得懂、练得会、用得上」。',
    cta: '开始探索',
    to: '/',
  },
  {
    title: '把抽象机理，<em>拆成看得懂的图解</em>',
    sub: '壁虎干黏附、荷叶自清洁、鲨鱼沟槽——旋转、缩放、一键爆炸，结构层次与装配关系一眼看清。',
    cta: '浏览案例智库',
    to: '/learn/cases',
  },
  {
    title: '问得懂，<em>多模态 AI 助教随叫随到</em>',
    sub: '文本、图片、语音都能问；先审后答的安全预检，回答有据可依，课堂问答不断线。',
    cta: '问问小智',
    to: '/learn/tutor',
  },
  {
    title: '练得会，<em>从自测到方案设计闭环</em>',
    sub: '答题智测定位薄弱点，学习路径按阶梯推进，智慧方案按约束生成 2–3 套可比较设计建议。',
    cta: '开始自测',
    to: '/learn/quiz',
  },
]

const cinemaIndex = ref(0)
const cinemaPaused = ref(false)
const cinemaElapsed = ref(0)
const CINEMA_DURATION = 5200
let cinemaTick = null

const cinemaCases = computed(() =>
  [...cases.value].sort((a, b) => Number(b.views || 0) - Number(a.views || 0)).slice(0, 4),
)
const cinemaSlides = computed(() =>
  CINEMA_COPY.map((copy, index) => ({ ...copy, item: cinemaCases.value[index] || null })),
)
const cinemaCount = computed(() => cinemaSlides.value.length)
const currentSlide = computed(() => cinemaSlides.value[cinemaIndex.value] || CINEMA_COPY[0])
const slideTitle = computed(() => currentSlide.value.title)
const slideSub = computed(() => currentSlide.value.sub)
const slideCta = computed(() => currentSlide.value.cta)
const slideTo = computed(() => currentSlide.value.to)
const activeCase = computed(() => currentSlide.value.item || null)
const cinemaProgress = computed(() => Math.min(100, (cinemaElapsed.value / CINEMA_DURATION) * 100))

const caseBrief = (text) => {
  const raw = String(text || '').replace(/\s+/g, ' ').trim()
  if (!raw) return '查看案例机理、关键参数与可交互 3D 模型。'
  return raw.length > 58 ? `${raw.slice(0, 58)}…` : raw
}

const stopCinema = () => {
  if (cinemaTick) {
    clearInterval(cinemaTick)
    cinemaTick = null
  }
}

const startCinema = () => {
  stopCinema()
  if (cinemaPaused.value || cinemaCount.value < 2) return
  cinemaTick = setInterval(() => {
    if (cinemaPaused.value) return
    cinemaElapsed.value += 40
    if (cinemaElapsed.value >= CINEMA_DURATION) {
      cinemaElapsed.value = 0
      cinemaIndex.value = (cinemaIndex.value + 1) % cinemaCount.value
    }
  }, 40)
}

const goCinema = (next) => {
  const total = cinemaCount.value
  if (!total) return
  cinemaIndex.value = ((next % total) + total) % total
  cinemaElapsed.value = 0
  startCinema()
}

const onCinemaEnter = () => {
  cinemaPaused.value = true
  stopCinema()
}

const onCinemaLeave = () => {
  cinemaPaused.value = false
  startCinema()
}

const welcomeStorageKey = () => `bio-welcome-shown.${profile.value?.id || 'guest'}`

const tryShowWelcome = () => {
  if (!isStudent.value || !profile.value?.id) return
  try {
    if (sessionStorage.getItem(welcomeStorageKey())) return
    sessionStorage.setItem(welcomeStorageKey(), '1')
  } catch {
    /* 仍展示一次提示 */
  }
  ElMessage({
    type: 'success',
    message: `${PAGE_TITLES.home} · 欢迎回来，${peerName(profile.value?.name)}`,
    duration: 2800,
    showClose: false,
  })
}

const completedIds = computed(() => profile.value?.progress?.completedCourseIds || [])
const progressPercent = computed(() => {
  if (!courses.value.length) return 0
  return (completedIds.value.length / courses.value.length) * 100
})
const studyMinutes = computed(() => sumMinutes(profile.value?.progress?.studyLog || []))
const todayStudyMinutes = computed(() => {
  const today = formatDay(new Date())
  return (profile.value?.progress?.studyLog || [])
    .filter((item) => item.date === today)
    .reduce((total, item) => total + Number(item.minutes || 0), 0)
})
const dailyGoalPercent = computed(() =>
  dailyGoalMinutes.value > 0
    ? Math.min(100, Math.round((todayStudyMinutes.value / dailyGoalMinutes.value) * 100))
    : 0,
)
const todayCases = computed(() => [...cases.value].sort((a, b) => b.views - a.views).slice(0, 3))

const dailyGoalStorageKey = () => `bio-daily-study-goal.${profile.value?.id || 'guest'}`

const loadDailyGoal = () => {
  if (!profile.value?.id) return
  try {
    const savedGoal = Number(localStorage.getItem(dailyGoalStorageKey()))
    dailyGoalMinutes.value = Number.isFinite(savedGoal) && savedGoal > 0 ? savedGoal : 90
  } catch {
    dailyGoalMinutes.value = 90
    ElMessage.warning('无法读取本地学习目标，已使用默认目标 90 分钟')
  }
}

const saveDailyGoal = (value) => {
  const goal = Number(value)
  if (!profile.value?.id || !Number.isFinite(goal) || goal <= 0) return
  dailyGoalMinutes.value = Math.round(goal)
  try {
    localStorage.setItem(dailyGoalStorageKey(), String(dailyGoalMinutes.value))
    ElMessage.success(`今日学习目标已设为 ${dailyGoalMinutes.value} 分钟`)
  } catch {
    ElMessage.error('学习目标保存失败，请检查浏览器本地存储设置')
  }
}

const shortcutTone = [
  { bg: 'rgba(14,124,134,0.14)', border: 'rgba(14,124,134,0.45)', shadow: 'rgba(14,124,134,0.28)' },
  { bg: 'rgba(208,139,44,0.14)', border: 'rgba(208,139,44,0.5)', shadow: 'rgba(208,139,44,0.28)' },
  { bg: 'rgba(31,169,122,0.14)', border: 'rgba(31,169,122,0.5)', shadow: 'rgba(31,169,122,0.28)' },
  { bg: 'rgba(58,123,168,0.14)', border: 'rgba(58,123,168,0.5)', shadow: 'rgba(58,123,168,0.28)' },
  { bg: 'rgba(94,115,136,0.16)', border: 'rgba(94,115,136,0.5)', shadow: 'rgba(94,115,136,0.25)' },
]

const shortcuts = computed(() => {
  if (isTeacher.value) {
    const copy = SHORTCUT_COPY.teacher
    return [
      { to: '/learn/admin?tab=insights', ...copy.insights, icon: 'admin' },
      { to: '/learn/admin?tab=questions', ...copy.questions, icon: 'quiz' },
      { to: '/learn/admin?tab=papers', ...copy.papers, icon: 'design' },
      { to: '/learn/admin?tab=cases', ...copy.cases, icon: 'cases' },
    ].map((item, index) => ({ ...item, tone: shortcutTone[index % shortcutTone.length] }))
  }
  const copy = SHORTCUT_COPY.student
  return [
    { to: '/learn/tutor', ...copy.tutor, icon: 'tutor' },
    { to: '/learn/cases', ...copy.cases, icon: 'cases' },
    { to: '/learn/quiz', ...copy.quiz, icon: 'quiz' },
    { to: '/learn/design', ...copy.design, icon: 'design' },
    { to: '/learn/path', ...copy.path, icon: 'path' },
  ].map((item, index) => ({ ...item, tone: shortcutTone[index % shortcutTone.length] }))
})

const chartTone = () => {
  const style = getComputedStyle(document.documentElement)
  return {
    axis: style.getPropertyValue('--bio-chart-axis').trim() || '#5E7388',
    label: style.getPropertyValue('--bio-chart-text').trim() || '#1B2A37',
    split: style.getPropertyValue('--bio-chart-split').trim() || 'rgba(94,115,136,0.18)',
    teal: style.getPropertyValue('--bio-teal').trim() || '#0E7C86',
    accent: style.getPropertyValue('--bio-accent').trim() || '#1FA97A',
    sand: style.getPropertyValue('--bio-sand').trim() || '#D08B2C',
  }
}

const clampScore = (value) => Math.max(0, Math.min(100, Math.round(Number.isFinite(value) ? value : 0)))

const withAlpha = (hex, alpha) => {
  const raw = String(hex || '').replace('#', '').trim()
  if (!/^([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw)) return `rgba(31,169,122,${alpha})`
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw
  const r = parseInt(full.slice(0, 2), 16)
  const g = parseInt(full.slice(2, 4), 16)
  const b = parseInt(full.slice(4, 6), 16)
  return `rgba(${r},${g},${b},${alpha})`
}

const toDayNumber = (dateStr) => {
  const [y, m, d] = String(dateStr || '').split('-').map(Number)
  if (!y || !m || !d) return null
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000)
}

const longestStreakDays = (logs) => {
  const days = [...new Set(logs.map((item) => toDayNumber(item.date)).filter((n) => n !== null))].sort((a, b) => a - b)
  let longest = 0
  let current = 0
  let prev = null
  for (const day of days) {
    current = prev !== null && day === prev + 1 ? current + 1 : 1
    if (current > longest) longest = current
    prev = day
  }
  return longest
}

const RADAR_DIMENSIONS = ['学习投入', '路径进度', '案例实战', '答题正确率', '知识巩固', '学习坚持']

/** 学习情况雷达（六维 0–100，全部来自真实数据；无记录维度按 0 展示并在 tooltip 说明） */
const radarData = computed(() => {
  const logs = (profile.value?.progress?.studyLog || []).filter((item) => Number(item.minutes || 0) > 0)
  const totalMinutes = logs.reduce((sum, item) => sum + Number(item.minutes || 0), 0)
  const activeDays = logs.length
  const goal = dailyGoalMinutes.value > 0 ? dailyGoalMinutes.value : 90
  const investScore = clampScore(activeDays ? (totalMinutes / activeDays / goal) * 100 : 0)

  const completedCount = completedIds.value.length
  const courseCount = courses.value.length
  const progressScore = courseCount ? clampScore((completedCount / courseCount) * 100) : 0

  const completedCaseIds = new Set(
    caseRecords.value.filter((item) => item?.type === 'complete').map((item) => item.caseId),
  )
  const caseCount = cases.value.length
  const caseScore = caseCount ? clampScore((completedCaseIds.size / caseCount) * 100) : 0

  const correctCount = quizAttempts.value.reduce((sum, item) => sum + Number(item?.correctCount || 0), 0)
  const questionCount = quizAttempts.value.reduce((sum, item) => sum + Number(item?.questionCount || 0), 0)
  const quizScore = questionCount ? clampScore((correctCount / questionCount) * 100) : 0

  const weaknesses = weaknessList.value.filter((item) => Number.isFinite(Number(item?.weakRate)))
  const avgWeak = weaknesses.length
    ? weaknesses.reduce((sum, item) => sum + Number(item.weakRate), 0) / weaknesses.length
    : 0
  const consolidateScore = weaknesses.length ? clampScore((1 - avgWeak) * 100) : 0

  const streak = longestStreakDays(logs)
  const streakScore = clampScore((streak / 7) * 100)

  return {
    values: [investScore, progressScore, caseScore, quizScore, consolidateScore, streakScore],
    details: [
      activeDays ? `活跃日均 ${Math.round(totalMinutes / activeDays)} 分钟 / 目标 ${goal} 分钟` : '暂无学习时长记录',
      `${completedCount}/${courseCount} 门课程已完成`,
      `${completedCaseIds.size}/${caseCount} 个案例已完成`,
      questionCount ? `${correctCount}/${questionCount} 题正确` : '暂无答题记录',
      weaknesses.length ? `全站薄弱知识点平均薄弱率 ${Math.round(avgWeak * 100)}%` : '暂无薄弱项数据',
      streak ? `最长连续学习 ${streak} 天` : '暂无连续学习记录',
    ],
    hasData: activeDays > 0 || completedCount > 0 || completedCaseIds.size > 0 || questionCount > 0,
  }
})

const radarOption = computed(() => {
  void theme.value
  const tone = chartTone()
  const { values, details } = radarData.value
  return {
    tooltip: {
      trigger: 'item',
      formatter: () =>
        ['<b>学习情况</b>', ...RADAR_DIMENSIONS.map((name, i) => `${name}：${values[i]} 分（${details[i]}）`)].join('<br/>'),
    },
    radar: {
      center: ['50%', '53%'],
      radius: '60%',
      splitNumber: 4,
      indicator: RADAR_DIMENSIONS.map((name) => ({ name, max: 100 })),
      axisName: { color: tone.label, fontSize: 10 },
      axisLine: { lineStyle: { color: tone.split } },
      splitLine: { lineStyle: { color: tone.split } },
      splitArea: { show: false },
    },
    series: [
      {
        type: 'radar',
        symbol: 'circle',
        symbolSize: 4,
        data: [
          {
            value: values,
            name: '学习情况',
            itemStyle: { color: tone.accent },
            lineStyle: { color: tone.accent, width: 2 },
            areaStyle: { color: withAlpha(tone.accent, 0.2) },
          },
        ],
      },
    ],
  }
})

const learningRanking = computed(() => {
  const dayCount = rankingPeriod.value === 'today' ? 1 : rankingPeriod.value === 'threeDays' ? 3 : 7
  const dateKeys = new Set()
  const today = new Date()
  for (let offset = 0; offset < dayCount; offset += 1) {
    const date = new Date(today)
    date.setDate(today.getDate() - offset)
    dateKeys.add(formatDay(date))
  }

  return students.value
    .map((student) => ({
      id: student.id,
      name: peerName(student.name),
      minutes: (student.progress?.studyLog || []).reduce(
        (total, log) => total + (dateKeys.has(log.date) ? Number(log.minutes || 0) : 0),
        0,
      ),
    }))
    .filter((student) => student.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name))
    .slice(0, 5)
})

const rankingOption = computed(() => {
  void theme.value
  const tone = chartTone()
  const list = [...learningRanking.value].reverse()
  return {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params) => {
        const item = params?.[0]
        if (!item) return ''
        return `${item.name} · ${item.value} 分钟`
      },
    },
    grid: { left: 4, right: 30, top: 4, bottom: 4, containLabel: true },
    xAxis: {
      type: 'value',
      name: '分',
      axisLabel: { color: tone.axis, fontSize: 10 },
      splitLine: { lineStyle: { color: tone.split } },
    },
    yAxis: {
      type: 'category',
      data: list.map((item, index) => `${learningRanking.value.length - index}  ${item.name}`),
      axisLabel: { color: tone.label, fontSize: 10 },
      axisLine: { show: false },
      axisTick: { show: false },
    },
    series: [
      {
        type: 'bar',
        data: list.map((item) => ({
          value: item.minutes,
          itemStyle: {
            color: item.id === profile.value?.id ? tone.sand : tone.teal,
            borderRadius: [0, 6, 6, 0],
          },
        })),
        barWidth: 12,
        label: {
          show: true,
          position: 'right',
          color: tone.label,
          fontSize: 10,
          formatter: '{c}',
        },
      },
    ],
  }
})

const load = async () => {
  loading.value = true
  error.value = ''
  try {
    const [caseRes, courseRes, studentRes] = await Promise.all([
      fetchCases({ _sort: 'views', _order: 'desc' }),
      fetchCourses(),
      fetchUsers({ role: 'student' }),
    ])
    cases.value = caseRes.list
    courses.value = courseRes
    students.value = studentRes
    if (profile.value?.id && !isGuest.value) {
      const tasks = [fetchUser(profile.value.id).catch(() => null)]
      if (isRealStudent.value) {
        tasks.push(fetchRecords({ userId: profile.value.id }, { silent: true }).catch(() => []))
        tasks.push(fetchQuizAttempts({ userId: profile.value.id }, { silent: true }).catch(() => []))
        tasks.push(fetchKnowledgeWeakness().catch(() => []))
      }
      const [latestUser, recordList, attemptList, weaknessItems] = await Promise.all(tasks)
      if (latestUser) {
        if (latestUser.progress) userStore.updateProgress(latestUser.progress)
        userStore.syncPoints(latestUser)
      }
      caseRecords.value = Array.isArray(recordList) ? recordList : []
      quizAttempts.value = Array.isArray(attemptList) ? attemptList : []
      weaknessList.value = Array.isArray(weaknessItems) ? weaknessItems : []
    }
  } catch (err) {
    error.value = err.userMessage || '首页数据加载失败'
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  loadDailyGoal()
  load()
  tryShowWelcome()
  if (isStudent.value) {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    cinemaPaused.value = reduce
    startCinema()
  }
})

onUnmounted(stopCinema)

watch(
  () => route.path,
  (path) => {
    if (path === '/') {
      load()
      tryShowWelcome()
    }
  },
)

watch(cinemaCount, (count) => {
  if (cinemaIndex.value >= count) cinemaIndex.value = 0
  if (count > 1 && isStudent.value) startCinema()
})

watch(() => profile.value?.id, loadDailyGoal)
</script>

<template>
  <div>
    <StateView :loading="loading" :error="error" @retry="load">
      <template #loading>
        <div class="grid gap-4 lg:grid-cols-3">
          <div v-for="n in 3" :key="n" class="bio-card p-5"><el-skeleton animated :rows="5" /></div>
        </div>
      </template>

      <section v-if="isTeacher" class="bio-card rise-in relative overflow-hidden p-6 md:p-8">
        <img :src="patternUrl" alt="" class="pointer-events-none absolute -right-6 top-4 h-28 w-32 opacity-70" />
        <div class="relative flex flex-col gap-6">
            <div class="max-w-2xl">
              <p class="text-sm text-accent">智能教学台 · 欢迎回来，{{ profile?.name }}</p>
              <h1 class="mt-2 text-2xl font-bold tracking-wide md:text-3xl">用智能学情驱动精准教学</h1>
              <p class="mt-3 text-sm leading-7 text-mist">
                智能教学台汇总班级高频提问、答题高频错题与薄弱知识点；可维护智能题库、智能组卷和案例资源，个人授课记录见「我的智慧档案」。
              </p>
            </div>
            <div class="flex w-full flex-col gap-3 sm:flex-row sm:items-stretch">
              <HeroMedia class-name="h-36 w-full rounded-2xl object-cover shadow-lift sm:h-auto sm:w-44" />
              <div class="grid min-w-[200px] flex-1 gap-3 text-sm text-mist">
                <div class="rounded-xl border border-[color:var(--bio-line)] bg-ink/50 px-4 py-3">
                  <p class="text-xs text-accent">本周教学焦点</p>
                  <p class="mt-1 text-paper">智能学情 + 薄弱知识点</p>
                </div>
                <div class="rounded-xl border border-[color:var(--bio-line)] bg-ink/40 px-4 py-3">
                  <p>案例智库 <span class="text-paper">{{ cases.length }}</span> 条</p>
                  <p class="mt-1">课程节点 <span class="text-paper">{{ courses.length }}</span> 个</p>
                </div>
              </div>
            </div>
        </div>
      </section>

      <!-- 学生端：沉浸式全出血首屏（影院方案 B） -->
      <template v-else-if="isStudent">
        <section
          class="cinema"
          aria-label="学习中心沉浸式轮播"
          @mouseenter="onCinemaEnter"
          @mouseleave="onCinemaLeave"
        >
          <div
            v-for="(slide, idx) in cinemaSlides"
            :key="`slide-${idx}`"
            class="cinema__slide"
            :class="{ 'is-active': idx === cinemaIndex }"
            :aria-hidden="idx !== cinemaIndex"
          >
            <img :src="slide.item?.cover || heroBiomech" :alt="slide.item?.title || '仿生机械设计案例'" draggable="false" />
          </div>
          <div class="cinema__scrim" aria-hidden="true"></div>
          <div class="cinema__progress" aria-hidden="true"><i :style="{ width: cinemaProgress + '%' }" /></div>

          <div class="cinema__copy">
            <span class="cinema__eyebrow">多模态人智交互 · 机械设计学习平台</span>
            <h1 class="cinema__title" :key="`title-${cinemaIndex}`" v-html="slideTitle"></h1>
            <p class="cinema__sub" :key="`sub-${cinemaIndex}`">{{ slideSub }}</p>
            <div class="cinema__actions">
              <router-link class="btn-accent" :to="slideTo">{{ slideCta }} <span aria-hidden="true">→</span></router-link>
              <router-link class="btn-line" to="/learn/cases">浏览案例智库 <span aria-hidden="true">↗</span></router-link>
            </div>
          </div>

          <aside v-if="activeCase" class="cinema__aside">
            <p class="cinema__aside-label">当前案例 · CASE</p>
            <h4 class="cinema__aside-title">{{ activeCase.title }}</h4>
            <p class="cinema__aside-desc">{{ caseBrief(activeCase.principle) }}</p>
            <div class="cinema__aside-tags">
              <span v-for="tag in (activeCase.tags || []).slice(0, 3)" :key="tag">{{ tag }}</span>
            </div>
            <router-link class="cinema__aside-link" :to="`/learn/cases/${activeCase.id}`">进入案例详情 →</router-link>
          </aside>

          <div class="cinema__thumbs" role="tablist" aria-label="轮播切换">
            <button
              v-for="(slide, idx) in cinemaSlides"
              :key="`thumb-${idx}`"
              type="button"
              role="tab"
              class="cinema__thumb"
              :class="{ 'is-active': idx === cinemaIndex }"
              :aria-selected="idx === cinemaIndex"
              :aria-label="`第 ${idx + 1} 张：${slide.item?.title || '仿生机械设计案例'}`"
              @click="goCinema(idx)"
            >
              <img :src="slide.item?.cover || heroBiomech" alt="" draggable="false" />
              <span>0{{ idx + 1 }}</span>
            </button>
          </div>
        </section>

        <div class="cinema-sheet">
          <div class="mx-auto w-full max-w-[1440px] px-4 md:px-6 lg:px-8">
            <div class="grid gap-4 lg:grid-cols-3">
              <div class="bio-card p-4">
                <p class="mb-3 text-xs text-mist">路径完成（实时刷新）</p>
                <div class="flex flex-wrap items-center justify-around gap-3">
                  <el-progress
                    type="circle"
                    :percentage="Math.round(progressPercent)"
                    :width="76"
                    :stroke-width="8"
                    color="var(--bio-teal)"
                  >
                    <template #default="{ percentage }">
                      <div class="text-center">
                        <p class="text-sm font-semibold">{{ percentage }}%</p>
                        <p class="text-[10px] text-mist">{{ completedIds.length }}/{{ courses.length }}</p>
                      </div>
                    </template>
                  </el-progress>
                  <div class="flex flex-col items-center gap-1">
                    <el-progress
                      type="circle"
                      :percentage="dailyGoalPercent"
                      :width="76"
                      :stroke-width="8"
                      color="var(--bio-accent)"
                    >
                      <template #default>
                        <div class="text-center leading-tight">
                          <p class="text-sm font-semibold">{{ todayStudyMinutes }}</p>
                          <p class="text-[10px] text-mist">分钟</p>
                        </div>
                      </template>
                    </el-progress>
                    <span class="text-[11px] text-mist">今日时长 / {{ dailyGoalMinutes }} 分</span>
                  </div>
                </div>
                <div class="mt-3 flex items-center justify-between gap-2 border-t border-[color:var(--bio-line)] pt-2">
                  <p class="text-[11px] text-mist">近 7 日累计 {{ studyMinutes }} 分钟</p>
                  <div class="flex items-center gap-1">
                    <span class="text-[11px] text-mist">今日目标</span>
                    <el-input-number
                      :model-value="dailyGoalMinutes"
                      :min="5"
                      :max="1440"
                      :step="5"
                      size="small"
                      controls-position="right"
                      class="daily-goal-input"
                      @change="saveDailyGoal"
                    />
                    <span class="text-[11px] text-mist">分</span>
                  </div>
                </div>
              </div>
              <div class="bio-card p-3">
                <div class="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <p class="text-xs font-medium text-mist">学习进度排名</p>
                  <el-radio-group v-model="rankingPeriod" size="small">
                    <el-radio-button label="today">今日</el-radio-button>
                    <el-radio-button label="threeDays">近三日</el-radio-button>
                    <el-radio-button label="week">一周</el-radio-button>
                  </el-radio-group>
                </div>
                <StudyChart
                  v-if="learningRanking.length"
                  :option="rankingOption"
                  height="160px"
                />
                <div v-else class="flex h-40 items-center justify-center text-xs text-mist">
                  当前时间段暂无学习记录
                </div>
              </div>
              <div class="bio-card p-3 lg:col-span-1">
                <p class="mb-1 text-xs text-mist">学习情况雷达</p>
                <StudyChart v-if="radarData.hasData" :option="radarOption" height="160px" />
                <div v-else class="flex h-40 items-center justify-center px-4 text-center text-xs text-mist">
                  完成学习、案例或答题后，自动生成六维学习情况雷达
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>

      <div :class="{ 'home-flow': isStudent }">
      <section class="mt-6">
        <h2 class="mb-3 text-lg font-semibold">{{ isTeacher ? '教学快捷入口' : '学习快捷入口' }}</h2>
        <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 desktop:grid-cols-5">
          <router-link
            v-for="(item, index) in shortcuts"
            :key="`${item.to}-${item.label}`"
            :to="item.to"
            class="shortcut-card rise-in flex items-start gap-3 p-4"
            :style="{
              '--i': index,
              '--sc-bg': item.tone.bg,
              '--sc-border': item.tone.border,
              '--sc-shadow': item.tone.shadow,
            }"
          >
            <div
              class="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl"
              :style="{ background: item.tone.bg, boxShadow: `inset 0 0 0 1px ${item.tone.border}` }"
            >
              <SmartIcon :name="item.icon" :size="30" />
            </div>
            <div>
              <p class="font-semibold">{{ item.label }}</p>
              <p class="mt-1 text-sm text-mist">{{ item.desc }}</p>
            </div>
          </router-link>
        </div>
      </section>

      <section class="mt-8">
        <div class="mb-3 flex items-center justify-between">
          <h2 class="text-lg font-semibold">{{ isTeacher ? '重点案例预览' : '今日推荐案例' }}</h2>
          <router-link to="/learn/cases" class="text-sm text-accent hover:underline">查看全部</router-link>
        </div>
        <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <CaseCard v-for="(item, index) in todayCases" :key="item.id" :item="item" :index="index" />
        </div>
      </section>
      </div>
    </StateView>
  </div>
</template>

<style scoped>
/* ===== 学生端：沉浸式全出血首屏（影院方案 B） ===== */
.cinema {
  position: relative;
  width: 100%;
  height: clamp(560px, 88vh, 820px);
  min-height: 560px;
  overflow: hidden;
  background: #04121a;
  isolation: isolate;
}
.cinema__slide {
  position: absolute;
  inset: 0;
  opacity: 0;
  transform: scale(1.06);
  transition: opacity 1.1s ease, transform 8s ease;
  will-change: opacity, transform;
}
.cinema__slide.is-active {
  opacity: 1;
  transform: scale(1);
  z-index: 1;
}
.cinema__slide img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.cinema__scrim {
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
  background:
    linear-gradient(180deg, rgba(3, 13, 19, 0.74) 0%, rgba(3, 13, 19, 0.28) 18%, rgba(3, 13, 19, 0) 36%),
    linear-gradient(0deg, rgba(3, 13, 19, 0.9) 0%, rgba(3, 13, 19, 0.52) 26%, rgba(3, 13, 19, 0.06) 56%, rgba(3, 13, 19, 0) 74%);
}
.cinema__progress {
  position: absolute;
  top: 56px;
  left: 0;
  right: 0;
  height: 2px;
  background: rgba(255, 255, 255, 0.14);
  z-index: 9;
}
.cinema__progress i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, #35c9b0, #7be0ad);
  border-radius: 2px;
  transition: width 0.08s linear;
}
.cinema__copy {
  position: absolute;
  z-index: 6;
  left: clamp(20px, 4vw, 56px);
  right: clamp(20px, 4vw, 56px);
  bottom: 112px;
  max-width: 780px;
  color: #fff;
}
.cinema__eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.12);
  border: 1px solid rgba(255, 255, 255, 0.2);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.1em;
  color: #c9f3e3;
  margin-bottom: 16px;
}
.cinema__eyebrow::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #7be0ad;
  box-shadow: 0 0 10px #7be0ad;
}
.cinema__title {
  margin: 0;
  font-size: clamp(34px, 4.6vw, 62px);
  line-height: 1.1;
  font-weight: 800;
  letter-spacing: -0.025em;
  color: #fff;
  text-shadow: 0 12px 40px rgba(0, 0, 0, 0.4);
  animation: cinemaIn 0.55s cubic-bezier(0.2, 0.7, 0.2, 1) both;
}
.cinema__title :deep(em) {
  display: inline-block;
  font-style: normal;
  color: #7be0ad;
}
.cinema__sub {
  margin: 16px 0 0;
  font-size: clamp(14px, 1.25vw, 17px);
  line-height: 1.7;
  color: rgba(255, 255, 255, 0.86);
  max-width: 600px;
  text-shadow: 0 2px 12px rgba(0, 0, 0, 0.4);
  animation: cinemaIn 0.5s cubic-bezier(0.2, 0.7, 0.2, 1) 0.05s both;
}
@keyframes cinemaIn {
  from {
    opacity: 0;
    transform: translateY(16px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
.cinema__actions {
  margin-top: 24px;
  display: flex;
  align-items: center;
  gap: 18px;
}
.btn-accent {
  height: 46px;
  padding: 0 26px;
  border: 0;
  border-radius: 999px;
  cursor: pointer;
  background: linear-gradient(135deg, #1fa97a, #0e7c86);
  color: #fff;
  font-size: 15px;
  font-weight: 650;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  text-decoration: none;
  box-shadow: 0 14px 34px -10px rgba(31, 169, 122, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.28);
  transition: transform 0.2s ease, box-shadow 0.2s ease;
}
.btn-accent:hover {
  transform: translateY(-1px);
  box-shadow: 0 18px 40px -10px rgba(31, 169, 122, 0.8), inset 0 1px 0 rgba(255, 255, 255, 0.28);
}
.btn-line {
  height: 46px;
  padding: 0 22px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.36);
  background: rgba(255, 255, 255, 0.08);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  color: #fff;
  font-size: 14.5px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  text-decoration: none;
  transition: background 0.2s ease, border-color 0.2s ease;
}
.btn-line:hover {
  background: rgba(255, 255, 255, 0.18);
  border-color: rgba(255, 255, 255, 0.6);
}
.cinema__aside {
  position: absolute;
  z-index: 7;
  right: clamp(20px, 4vw, 56px);
  bottom: 112px;
  width: 300px;
  padding: 18px;
  border-radius: 20px;
  background: rgba(8, 22, 30, 0.46);
  border: 1px solid rgba(255, 255, 255, 0.16);
  backdrop-filter: blur(20px) saturate(150%);
  -webkit-backdrop-filter: blur(20px) saturate(150%);
  color: #fff;
  box-shadow: 0 24px 50px -24px rgba(0, 0, 0, 0.6);
}
.cinema__aside-label {
  font-size: 11px;
  letter-spacing: 0.14em;
  color: #9fe7cd;
  font-weight: 700;
  margin: 0 0 8px;
}
.cinema__aside-title {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.4;
}
.cinema__aside-desc {
  margin: 8px 0 14px;
  font-size: 12.5px;
  line-height: 1.75;
  color: rgba(255, 255, 255, 0.76);
}
.cinema__aside-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 14px;
}
.cinema__aside-tags span {
  font-size: 11px;
  padding: 4px 9px;
  border-radius: 99px;
  background: rgba(123, 224, 173, 0.14);
  border: 1px solid rgba(123, 224, 173, 0.28);
  color: #c9f3e3;
}
.cinema__aside-link {
  color: #7be0ad;
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.cinema__aside-link:hover {
  text-decoration: underline;
}
.cinema__thumbs {
  position: absolute;
  z-index: 8;
  left: 50%;
  bottom: 34px;
  transform: translateX(-50%);
  display: flex;
  gap: 8px;
  padding: 7px;
  border-radius: 16px;
  background: rgba(6, 18, 26, 0.46);
  border: 1px solid rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
}
.cinema__thumb {
  position: relative;
  width: 74px;
  height: 44px;
  padding: 0;
  border: 0;
  border-radius: 10px;
  overflow: hidden;
  cursor: pointer;
  opacity: 0.52;
  transition: opacity 0.25s ease, transform 0.25s ease;
  background: #0b1a22;
}
.cinema__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.cinema__thumb:hover {
  opacity: 0.86;
}
.cinema__thumb.is-active {
  opacity: 1;
  transform: translateY(-2px);
  box-shadow: 0 0 0 2px #7be0ad;
}
.cinema__thumb span {
  position: absolute;
  left: 5px;
  bottom: 4px;
  color: #fff;
  font-size: 9.5px;
  font-weight: 700;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.85);
}
.cinema-sheet {
  position: relative;
  z-index: 12;
  margin-top: -26px;
  border-radius: 28px 28px 0 0;
  background: var(--bio-page);
  padding-top: 26px;
  padding-bottom: 4px;
}
.home-flow {
  width: 100%;
  max-width: 1440px;
  margin: 0 auto;
  padding: 0 1rem 1.5rem;
}
@media (min-width: 768px) {
  .home-flow {
    padding: 0 1.5rem 1.5rem;
  }
}
@media (min-width: 1024px) {
  .home-flow {
    padding: 0 2rem 1.5rem;
  }
}
@media (max-width: 1180px) {
  .cinema__aside {
    display: none;
  }
}
@media (max-width: 720px) {
  .cinema {
    height: 82vh;
    min-height: 540px;
  }
  .cinema__copy {
    bottom: 104px;
  }
  .cinema__thumb {
    width: 54px;
    height: 34px;
  }
  .cinema__actions {
    gap: 12px;
    flex-wrap: wrap;
  }
}
@media (prefers-reduced-motion: reduce) {
  .cinema__slide {
    transition: opacity 0.2s ease;
    transform: none;
  }
  .cinema__title,
  .cinema__sub {
    animation: none;
  }
}
</style>
