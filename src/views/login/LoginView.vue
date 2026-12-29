<script setup>
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Lock, Monitor, Moon, School, Sunny, User } from '@element-plus/icons-vue'
import {
  Collection,
  Reading,
  ChatDotRound,
  EditPen,
  Guide,
  DataAnalysis,
  TrendCharts,
  FolderOpened,
  Postcard,
  Cloudy,
} from '@element-plus/icons-vue'
import BrandLogo from '@/components/common/BrandLogo.vue'
import http from '@/api/http'
import { useAuth } from '@/composables/useAuth'
import { useTheme } from '@/composables/useTheme'
import { PRODUCT_NAME } from '@/types/labels'

const router = useRouter()
const route = useRoute()
const { login, register, guestLogin } = useAuth()
const { isDark, toggleTheme } = useTheme()

const loading = ref(false)
const isPlaying = ref(false)
const videoReady = ref(false)
const videoRef = ref(null)
const playbackController = ref(null)
const formRef = ref(null)
const passwordRef = ref(null)
const captchaInputRef = ref(null)
/** 登录失败提示：方案 B —— 校验通过前不启动动效，失败只在表单顶部显示简短错误条 */
const loginError = reactive({ field: '', text: '' })
const clearLoginError = () => {
  loginError.field = ''
  loginError.text = ''
}
const form = reactive({
  username: '',
  password: '',
  role: 'student',
  captchaAnswer: '',
})

/** 随机计算题验证码：题目与 id 由后端下发，答案由后端校验（一次性、5 分钟有效） */
const captcha = reactive({ id: '', question: '' })
const loadCaptcha = async () => {
  try {
    const { data } = await http.get('/auth/captcha', { silent: true })
    captcha.id = data.id || ''
    captcha.question = data.question || ''
  } catch {
    captcha.id = ''
    captcha.question = '点击刷新'
  }
  form.captchaAnswer = ''
  regForm.captchaAnswer = ''
}
onMounted(loadCaptcha)

/** 验证码题目：逐字符循环上色 + 斜体展示（仅展示层，校验仍由后端完成） */
const CAPTCHA_COLORS = ['var(--captcha-1)', 'var(--captcha-2)', 'var(--captcha-3)']
const captchaChars = computed(() => (captcha.question || '点击刷新').split(''))

/** 角色选择支持方向键切换（radiogroup 键盘约定） */
const onRoleKey = (event, target) => {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
  event.preventDefault()
  target.role = target.role === 'student' ? 'teacher' : 'student'
  const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
  buttons[target.role === 'student' ? 0 : 1]?.focus()
}

const rules = {
  username: [{ required: true, message: '请输入账号', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
  role: [{ required: true, message: '请选择角色', trigger: 'change' }],
  captchaAnswer: [{ required: true, message: '请输入验证码', trigger: ['blur', 'change'] }],
}

/** 登录 / 注册 切换 */
const mode = ref('login')
const regFormRef = ref(null)
const regForm = reactive({
  username: '',
  password: '',
  role: 'student',
  inviteCode: '',
  captchaAnswer: '',
})
const regRules = {
  username: [
    { required: true, message: '请输入账号', trigger: 'blur' },
    { pattern: /^[A-Za-z0-9_]{3,20}$/, message: '账号需为 3-20 位字母、数字或下划线', trigger: 'blur' },
  ],
  password: [
    { required: true, message: '请输入密码', trigger: 'blur' },
    { min: 6, max: 20, message: '密码长度需为 6-20 位', trigger: 'blur' },
  ],
  captchaAnswer: [{ required: true, message: '请输入验证码计算结果', trigger: ['blur', 'change'] }],
}

const resolveHome = (role) => (role === 'teacher' ? '/learn/admin' : '/learn/home')

const waitForVideoEnd = (video, signal) =>
  new Promise((resolve, reject) => {
    const cleanup = () => {
      video.removeEventListener('ended', onEnded)
      video.removeEventListener('error', onError)
      signal.removeEventListener('abort', onAbort)
    }
    const onEnded = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(new Error('登录动画视频播放失败'))
    }
    const onAbort = () => {
      cleanup()
      resolve()
    }
    video.addEventListener('ended', onEnded, { once: true })
    video.addEventListener('error', onError, { once: true })
    signal.addEventListener('abort', onAbort, { once: true })
  })

const playLoginVideo = async (signal) => {
  await nextTick()
  const video = videoRef.value
  if (!video) throw new Error('登录动画视频未能加载')

  await Promise.all([video.play(), waitForVideoEnd(video, signal)])
}

const resetLoginAnimation = () => {
  playbackController.value?.abort()
  videoRef.value?.pause()
  isPlaying.value = false
  videoReady.value = false
}

const submit = async () => {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid || loading.value) return
  if (!String(form.captchaAnswer).trim()) {
    loginError.field = 'captcha'
    loginError.text = '请填验证码'
    nextTick(() => captchaInputRef.value?.focus?.())
    return
  }
  clearLoginError()
  const credentials = { ...form, captchaId: captcha.id, captchaAnswer: String(form.captchaAnswer).trim() }
  loading.value = true

  // 方案 B：先校验，校验通过后才播放登录动效；失败路径完全不触碰媒体状态
  try {
    await login(credentials)
  } catch (err) {
    loading.value = false
    const message = String(err?.message || err?.userMessage || '')
    if (/验证码/.test(message)) {
      loginError.field = 'captcha'
      loginError.text = '验证码错误'
    } else if (/尝试过多|稍后再试|频繁/.test(message)) {
      loginError.field = 'general'
      loginError.text = '请稍后再试'
    } else if (/切换|入口/.test(message)) {
      loginError.field = 'general'
      loginError.text = '请切换角色'
    } else if (/密码|账号/.test(message)) {
      loginError.field = 'password'
      loginError.text = '账号或密码错误'
    } else {
      loginError.field = 'general'
      loginError.text = '登录失败'
    }
    // 服务端验证码一次性作废：任何失败都换新题，避免再次提交直接过期
    await loadCaptcha()
    if (loginError.field === 'password') {
      form.password = ''
      nextTick(() => passwordRef.value?.focus?.())
    } else if (loginError.field === 'captcha') {
      nextTick(() => captchaInputRef.value?.focus?.())
    }
    return
  }

  isPlaying.value = true
  videoReady.value = false
  const controller = new AbortController()
  playbackController.value = controller
  try {
    const videoError = await playLoginVideo(controller.signal).then(
      () => null,
      (error) => error,
    )
    if (videoError) {
      resetLoginAnimation()
      ElMessage.warning('动画未播放')
    }
    const queried = typeof route.query.redirect === 'string' ? route.query.redirect : ''
    let redirect = queried || resolveHome(credentials.role)
    if (credentials.role === 'student' && redirect.startsWith('/learn/admin')) redirect = '/learn/home'
    if (credentials.role === 'teacher' && !queried) redirect = '/learn/admin'
    await router.replace(redirect || resolveHome(credentials.role))
  } finally {
    controller.abort()
    playbackController.value = null
    loading.value = false
  }
}

const DEMO_PASSWORD = 'Aimech@2026#Demo!'

const fillDemo = (role) => {
  clearLoginError()
  form.role = role
  form.username = role === 'teacher' ? 'teach' : 'stu'
  form.password = DEMO_PASSWORD
}

const toggleMode = () => {
  clearLoginError()
  mode.value = mode.value === 'login' ? 'register' : 'login'
  resetLoginAnimation()
}

const submitRegister = async () => {
  const valid = await regFormRef.value?.validate().catch(() => false)
  if (!valid || loading.value) return
  const inviteCode = regForm.inviteCode.trim()
  if (regForm.role === 'teacher' && !inviteCode) {
    ElMessage.error('请填邀请码')
    return
  }
  if (!String(regForm.captchaAnswer).trim()) {
    ElMessage.error('请填验证码')
    return
  }
  loading.value = true
  try {
    const user = await register({
      username: regForm.username.trim(),
      password: regForm.password,
      role: regForm.role,
      inviteCode,
      captchaId: captcha.id,
      captchaAnswer: String(regForm.captchaAnswer).trim(),
    })
    const queried = typeof route.query.redirect === 'string' ? route.query.redirect : ''
    let redirect = queried || resolveHome(user.role)
    if (user.role === 'student' && redirect.startsWith('/learn/admin')) redirect = '/learn/home'
    await router.replace(redirect || resolveHome(user.role))
  } catch (err) {
    loadCaptcha()
    ElMessage.error('注册失败')
  } finally {
    loading.value = false
  }
}

const enterAsGuest = async () => {
  if (loading.value) return
  loading.value = true
  try {
    await guestLogin()
    const queried = typeof route.query.redirect === 'string' ? route.query.redirect : ''
    const redirect = queried && !queried.startsWith('/learn/admin') ? queried : '/learn/tutor'
    await router.replace(redirect)
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="login-page relative flex min-h-screen flex-col items-center justify-center overflow-hidden px-4 py-10">
    <button
      type="button"
      class="theme-toggle absolute right-4 top-4 z-10 flex items-center gap-1 text-sm"
      @click="toggleTheme"
    >
      <el-icon><component :is="isDark ? Sunny : Moon" /></el-icon>
      {{ isDark ? '浅色' : '深色' }}
    </button>

    <div class="pointer-events-none absolute inset-0">
      <div class="ambient ambient--teal" />
      <div class="ambient ambient--sand" />
    </div>

    <div class="relative my-auto grid w-full max-w-5xl overflow-hidden rounded-2xl border border-[color:var(--bio-line)] bg-panel shadow-lift lg:grid-cols-2">
      <section class="login-left hidden flex-col items-center justify-center gap-4 p-8 text-center lg:flex">
        <BrandLogo size="2xl" />
        <h1 class="text-3xl font-bold tracking-wide text-paper">{{ PRODUCT_NAME }}</h1>
        <p class="keyword-line">
          <span>AI助教</span>
          <i aria-hidden="true">|</i>
          <span>仿生设计</span>
          <i aria-hidden="true">|</i>
          <span>智慧教学</span>
        </p>
        <div class="relative h-40 w-full max-w-[420px] overflow-hidden rounded-2xl shadow-lift">
          <img
            src="/media/login-mec.jpg"
            alt="MEC 齿轮机构"
            class="absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ease-in-out"
            :class="videoReady ? 'opacity-0' : 'opacity-100'"
          />
          <video
            v-if="isPlaying"
            ref="videoRef"
            src="/media/login-chilun.mp4"
            poster="/media/login-mec.jpg"
            muted
            playsinline
            preload="auto"
            aria-hidden="true"
            class="absolute inset-0 h-full w-full object-cover opacity-0 transition-opacity duration-300 ease-in-out"
            :class="videoReady ? 'opacity-100' : 'opacity-0'"
            @canplay="videoReady = true"
          />
        </div>
        <ul class="feature-list w-full max-w-[420px] space-y-2.5 text-left text-sm">
          <li class="feature-row">
            <span class="feature-tile feature-tile--teal">
              <el-icon :size="18"><Collection /></el-icon>
            </span>
            <div class="min-w-0">
              <p class="feature-title">学生端</p>
              <div class="feature-chips">
                <span class="feature-chip"><el-icon :size="12"><Reading /></el-icon>案例库</span>
                <span class="feature-chip"><el-icon :size="12"><ChatDotRound /></el-icon>小智AI</span>
                <span class="feature-chip"><el-icon :size="12"><EditPen /></el-icon>答题智测</span>
                <span class="feature-chip"><el-icon :size="12"><Guide /></el-icon>智能学习路径</span>
              </div>
            </div>
          </li>
          <li class="feature-row">
            <span class="feature-tile feature-tile--sand">
              <el-icon :size="18"><DataAnalysis /></el-icon>
            </span>
            <div class="min-w-0">
              <p class="feature-title">教师端</p>
              <div class="feature-chips">
                <span class="feature-chip"><el-icon :size="12"><TrendCharts /></el-icon>智能学情</span>
                <span class="feature-chip"><el-icon :size="12"><Guide /></el-icon>教学路径</span>
                <span class="feature-chip"><el-icon :size="12"><FolderOpened /></el-icon>案例管理</span>
                <span class="feature-chip"><el-icon :size="12"><Postcard /></el-icon>智慧档案</span>
              </div>
            </div>
          </li>
        </ul>
        <p class="w-full max-w-[420px] text-xs leading-6 text-mist">
          面向机械与机器人专业的仿生设计学习平台。用案例机理、参数表和智慧方案推荐，把生物灵感落到可校核的机械方案。
        </p>
      </section>

      <section class="flex flex-col items-center justify-center border-t border-[color:var(--bio-line)] p-6 sm:p-10 lg:border-l lg:border-t-0">
        <div class="w-full max-w-[330px]">
          <div class="mb-6 flex items-center justify-center gap-3 lg:hidden">
            <BrandLogo size="lg" />
            <div class="text-left">
              <p class="font-semibold">{{ PRODUCT_NAME }}</p>
            </div>
          </div>

          <div class="flex flex-col items-center gap-2.5">
            <span class="cloud-emblem">
              <el-icon :size="22"><Cloudy /></el-icon>
            </span>
            <h2 class="login-teal-text text-center text-base font-semibold tracking-wide">AIMech2.0 云部署</h2>
          </div>
          <div class="form-rule" />

          <template v-if="mode === 'login'">
          <el-form ref="formRef" :model="form" :rules="rules" label-position="top" @submit.prevent>
            <div v-if="loginError.text" class="login-error" role="alert" aria-live="assertive">
              <span class="login-error__icon" aria-hidden="true">!</span>
              <span>{{ loginError.text }}</span>
            </div>
            <el-form-item label="角色" prop="role" class="role-item">
              <div class="role-cards" role="radiogroup" aria-label="角色" @keydown="onRoleKey($event, form)">
                <button
                  type="button"
                  role="radio"
                  :aria-checked="form.role === 'student'"
                  class="role-card"
                  :class="{ 'role-card--active': form.role === 'student' }"
                  @click="form.role = 'student'; clearLoginError()"
                >
                  <el-icon :size="16"><School /></el-icon>学生
                </button>
                <button
                  type="button"
                  role="radio"
                  :aria-checked="form.role === 'teacher'"
                  class="role-card"
                  :class="{ 'role-card--active': form.role === 'teacher' }"
                  @click="form.role = 'teacher'; clearLoginError()"
                >
                  <el-icon :size="16"><Monitor /></el-icon>教师
                </button>
              </div>
            </el-form-item>
            <el-form-item label="账号" prop="username">
              <el-input
                v-model="form.username"
                placeholder="请输入账号"
                autocomplete="username"
                :prefix-icon="User"
                @input="clearLoginError"
              />
            </el-form-item>
            <el-form-item label="密码" prop="password" :class="{ 'login-item-error': loginError.field === 'password' }">
              <el-input
                ref="passwordRef"
                v-model="form.password"
                type="password"
                show-password
                placeholder="请输入密码"
                autocomplete="current-password"
                :prefix-icon="Lock"
                @input="clearLoginError"
                @keyup.enter="submit"
              />
            </el-form-item>
            <el-form-item label="验证码" prop="captchaAnswer" :class="{ 'login-item-error': loginError.field === 'captcha' }">
              <div class="flex w-full items-center gap-2">
                <el-input
                  ref="captchaInputRef"
                  v-model="form.captchaAnswer"
                  placeholder="计算结果"
                  inputmode="numeric"
                  @input="clearLoginError"
                  @keyup.enter="submit"
                />
                <button
                  type="button"
                  title="点击刷新"
                  class="captcha-btn"
                  @click="loadCaptcha"
                >
                  <span class="captcha-text">
                    <span
                      v-for="(ch, i) in captchaChars"
                      :key="i"
                      :style="{ color: CAPTCHA_COLORS[i % CAPTCHA_COLORS.length] }"
                    >{{ ch }}</span>
                  </span>
                </button>
              </div>
            </el-form-item>
            <div class="mb-3 grid grid-cols-2 gap-2">
              <el-button class="test-fill-btn w-full" plain @click="fillDemo('student')">填入学生测试账号</el-button>
              <el-button class="test-fill-btn w-full" plain @click="fillDemo('teacher')">填入教师测试账号</el-button>
            </div>
            <el-button class="w-full btn-accent" type="primary" :loading="loading" @click="submit">
              登<span class="inline-block w-2"></span>录
            </el-button>

            <div class="my-4 flex items-center gap-3 text-xs text-mist">
              <span class="h-px flex-1 bg-[color:var(--bio-line)]" aria-hidden="true" />
              或
              <span class="h-px flex-1 bg-[color:var(--bio-line)]" aria-hidden="true" />
            </div>
            <el-button class="w-full" plain :disabled="loading" @click="enterAsGuest">
              游客体验 · 限 3 次提问
            </el-button>
            <p class="mt-2.5 text-center text-xs leading-5 text-mist">
              登录后可继续享受AI伴学并解锁案例库、商城积分与学习档案！
            </p>
          </el-form>
          <div class="mt-4 text-center text-xs text-mist">
            还没有账号？
            <button type="button" class="font-medium text-accent hover:underline" @click="toggleMode">立即注册</button>
          </div>
          </template>

          <template v-else>
            <el-form ref="regFormRef" :model="regForm" :rules="regRules" label-position="top" @submit.prevent>
              <el-form-item label="角色" prop="role" class="role-item">
                <div class="role-cards" role="radiogroup" aria-label="角色" @keydown="onRoleKey($event, regForm)">
                  <button
                    type="button"
                    role="radio"
                    :aria-checked="regForm.role === 'student'"
                    class="role-card"
                    :class="{ 'role-card--active': regForm.role === 'student' }"
                    @click="regForm.role = 'student'"
                  >
                    <el-icon :size="16"><School /></el-icon>学生
                  </button>
                  <button
                    type="button"
                    role="radio"
                    :aria-checked="regForm.role === 'teacher'"
                    class="role-card"
                    :class="{ 'role-card--active': regForm.role === 'teacher' }"
                    @click="regForm.role = 'teacher'"
                  >
                    <el-icon :size="16"><Monitor /></el-icon>教师
                  </button>
                </div>
              </el-form-item>
              <el-form-item label="账号" prop="username">
                <el-input v-model="regForm.username" placeholder="3-20 位字母、数字或下划线" autocomplete="username" :prefix-icon="User" />
              </el-form-item>
              <el-form-item label="密码" prop="password">
                <el-input
                  v-model="regForm.password"
                  type="password"
                  show-password
                  placeholder="6-20 位"
                  autocomplete="new-password"
                  :prefix-icon="Lock"
                  @keyup.enter="submitRegister"
                />
              </el-form-item>
              <el-form-item v-if="regForm.role === 'teacher'" label="教师邀请码" prop="inviteCode" required>
                <el-input v-model="regForm.inviteCode" placeholder="向管理员获取邀请码" />
              </el-form-item>
              <el-form-item label="验证码" prop="captchaAnswer">
                <div class="flex w-full items-center gap-2">
                  <el-input
                    v-model="regForm.captchaAnswer"
                    placeholder="计算结果"
                    inputmode="numeric"
                    @keyup.enter="submitRegister"
                  />
                  <button
                    type="button"
                    title="点击刷新"
                    class="captcha-btn"
                    @click="loadCaptcha"
                  >
                    <span class="captcha-text">
                      <span
                        v-for="(ch, i) in captchaChars"
                        :key="i"
                        :style="{ color: CAPTCHA_COLORS[i % CAPTCHA_COLORS.length] }"
                      >{{ ch }}</span>
                    </span>
                  </button>
                </div>
              </el-form-item>
              <el-button class="w-full btn-accent" type="primary" :loading="loading" @click="submitRegister">
                注册并进入
              </el-button>
              <p class="mt-3 text-center text-xs leading-5 text-mist">
                {{
                  regForm.role === 'teacher'
                    ? '教师账号可进入智能学情、教学路径、案例管理与智慧档案。'
                    : '学生账号可进入案例库、小智、答题智测、积分与学习路径。'
                }}
              </p>
              <div class="mt-4 text-center text-xs text-mist">
                已有账号？
                <button type="button" class="font-medium text-accent hover:underline" @click="toggleMode">返回登录</button>
              </div>
            </el-form>
          </template>
        </div>
      </section>
    </div>

    <a
      class="repo-link relative mt-6"
      href="https://github.com/A1956/AIMech"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="在 GitHub 上查看 AIMech 仓库（新窗口打开）"
    >
      <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
        <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
      </svg>
      <span>github.com/A1956/AIMech</span>
    </a>
  </div>
</template>

<style scoped>
.feature-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.feature-row {
  display: flex;
  align-items: center;
  width: 100%;
  gap: 0.625rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--bio-line);
  border-radius: 0.75rem;
  background: color-mix(in srgb, var(--bio-panel) 55%, transparent);
  transition: border-color 0.2s ease, transform 0.2s ease;
}
.feature-row:hover {
  border-color: color-mix(in srgb, var(--bio-accent) 45%, transparent);
  transform: translateY(-1px);
}
.feature-row--live {
  align-items: center;
  border-color: color-mix(in srgb, var(--bio-accent) 38%, transparent);
  background: color-mix(in srgb, var(--bio-accent) 12%, transparent);
}
.feature-tile {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 0.5rem;
  color: var(--bio-accent);
}
.feature-tile--teal {
  background: color-mix(in srgb, var(--bio-teal) 16%, transparent);
}
.feature-tile--sand {
  background: color-mix(in srgb, var(--bio-sand) 18%, transparent);
}
.feature-tile--accent {
  background: color-mix(in srgb, var(--bio-accent) 18%, transparent);
}
.feature-title {
  font-weight: 600;
  color: var(--bio-paper);
  line-height: 1.5rem;
}
.feature-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem;
  margin-top: 0.25rem;
  font-size: 0.75rem;
  color: var(--bio-mist);
}
.feature-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.1875rem;
  padding: 0.0625rem 0.375rem;
  border: 1px solid var(--bio-line);
  border-radius: 9999px;
  background: color-mix(in srgb, var(--bio-ink) 30%, transparent);
  white-space: nowrap;
}
.feature-chip .el-icon {
  color: var(--bio-accent);
}
.feature-live-text {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--bio-paper);
  letter-spacing: 0.01em;
}
.login-page {
  --login-teal-text: #0b666e;
  --login-err: #c0392b;
  --login-err-bg: #fdf0ee;
  --login-err-line: #f0c3bd;
  --captcha-1: #157a57;
  --captcha-2: #0b666e;
  --captcha-3: #8a5510;
}
:global(html.dark .login-page) {
  --login-teal-text: #6cc7d0;
  --login-err: #ff8f82;
  --login-err-bg: #2a1717;
  --login-err-line: #5a2b28;
  --captcha-1: #7be0ad;
  --captcha-2: #6cc7d0;
  --captcha-3: #e3b341;
}
.login-error {
  display: flex;
  align-items: flex-start;
  gap: 0.4rem;
  margin-bottom: 0.75rem;
  padding: 0.5rem 0.65rem;
  border: 1px solid var(--login-err-line);
  border-radius: 0.625rem;
  background: var(--login-err-bg);
  color: var(--login-err);
  font-size: 0.8125rem;
  line-height: 1.5;
  animation: login-error-in 0.18s ease-out;
}
.login-error__icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 1rem;
  height: 1rem;
  margin-top: 0.05rem;
  border-radius: 50%;
  background: var(--login-err);
  color: #fff;
  font-size: 0.625rem;
  font-weight: 700;
}
@keyframes login-error-in {
  from {
    opacity: 0;
    transform: translateY(-3px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
.login-item-error :deep(.el-input__wrapper) {
  box-shadow: 0 0 0 1px var(--login-err) inset;
}
.login-page button:focus-visible {
  outline: 2px solid var(--login-teal-text);
  outline-offset: 2px;
}
.login-teal-text {
  color: var(--login-teal-text);
}
.ambient {
  position: absolute;
  border-radius: 9999px;
  filter: blur(64px);
  pointer-events: none;
}
.ambient--teal {
  left: -5rem;
  top: 2.5rem;
  width: 18rem;
  height: 18rem;
  background: radial-gradient(circle, color-mix(in srgb, var(--bio-teal) 24%, transparent), transparent 70%);
}
.ambient--sand {
  right: -3rem;
  bottom: -3rem;
  width: 20rem;
  height: 20rem;
  background: radial-gradient(circle, color-mix(in srgb, var(--bio-sand) 18%, transparent), transparent 70%);
}
.test-fill-btn {
  height: 2.5rem;
  padding: 0 0.5rem;
  font-size: 0.8125rem;
}
.test-fill-btn + .test-fill-btn {
  margin-left: 0;
}
.keyword-line {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  margin: 0;
  font-size: 0.8125rem;
  font-weight: 500;
  letter-spacing: 0.06em;
  color: var(--login-teal-text);
}
.keyword-line i {
  font-style: normal;
  opacity: 0.4;
}
.login-left {
  background: linear-gradient(
    165deg,
    color-mix(in srgb, var(--bio-teal) 10%, var(--bio-panel)) 0%,
    color-mix(in srgb, var(--bio-teal) 5%, var(--bio-panel)) 55%,
    color-mix(in srgb, var(--bio-sand) 9%, var(--bio-panel)) 100%
  );
}
.cloud-emblem {
  display: grid;
  place-items: center;
  width: 3rem;
  height: 3rem;
  border-radius: 0.9375rem;
  color: #fff;
  background: linear-gradient(135deg, var(--bio-teal), var(--bio-accent));
  box-shadow: 0 10px 20px color-mix(in srgb, var(--bio-teal) 30%, transparent);
}
.form-rule {
  height: 1px;
  margin: 0.9375rem 0 0.8125rem;
  background: linear-gradient(90deg, transparent, var(--bio-line), transparent);
}
.role-cards {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.625rem;
  width: 100%;
}
.role-card {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  padding: 0.5rem 0.375rem;
  border: 1.5px solid var(--bio-line);
  border-radius: 0.75rem;
  background: color-mix(in srgb, var(--bio-panel) 80%, transparent);
  color: var(--bio-mist);
  font-size: 0.875rem;
  cursor: pointer;
  transition: border-color 0.18s ease, color 0.18s ease, background-color 0.18s ease, box-shadow 0.18s ease;
}
.role-card:hover {
  border-color: color-mix(in srgb, var(--bio-teal) 45%, transparent);
}
.role-card--active {
  border-color: var(--bio-teal);
  color: #fff;
  font-weight: 600;
  background: linear-gradient(135deg, var(--bio-teal), color-mix(in srgb, var(--bio-teal) 76%, #000));
  box-shadow: 0 6px 16px color-mix(in srgb, var(--bio-teal) 38%, transparent);
}
.role-card--active:hover {
  border-color: var(--bio-teal);
}
.captcha-btn {
  flex-shrink: 0;
  min-width: 104px;
  height: 32px;
  padding: 0 0.75rem;
  border: 1px solid var(--bio-line);
  border-radius: 0.5rem;
  background: color-mix(in srgb, var(--bio-panel) 70%, transparent);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.captcha-btn:hover {
  border-color: color-mix(in srgb, var(--bio-teal) 45%, transparent);
}
.role-item :deep(.el-form-item__label) {
  width: 100%;
  justify-content: center;
  letter-spacing: normal;
}
:deep(.el-form-item) {
  margin-bottom: 14px;
}
.captcha-text {
  font-family: 'Georgia', 'Times New Roman', serif;
  font-style: italic;
  font-weight: 700;
  letter-spacing: 0.14em;
  white-space: nowrap;
  user-select: none;
}
.captcha-text > span {
  display: inline-block;
  text-shadow: 0 0 1px currentColor;
}
.repo-link {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  flex-shrink: 0;
  font-size: 0.8125rem;
  line-height: 1.4;
  color: var(--bio-mist);
  text-decoration: none;
  transition: color 0.18s ease;
}
.repo-link:hover {
  color: var(--login-teal-text);
  text-decoration: underline;
}
.repo-link:focus-visible {
  outline: 2px solid var(--login-teal-text);
  outline-offset: 2px;
  border-radius: 0.25rem;
}
:global(html.dark .login-page) .repo-link {
  color: color-mix(in srgb, var(--bio-mist) 85%, transparent);
}
:global(html.dark .login-page) .repo-link:hover {
  color: var(--login-teal-text);
}
</style>

