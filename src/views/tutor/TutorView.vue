<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { Delete, Headset, Microphone, Mute, Picture, Plus, Promotion, VideoPause } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { fetchCases } from '@/api/case'
import {
  createConversation,
  createMessage,
  fetchConversations,
  fetchMessages,
  patchConversation,
  removeConversation,
  removeMessage,
} from '@/api/chat'
import CaseRefCard from '@/components/business/CaseRefCard.vue'
import MechModel3D from '@/components/three/MechModel3D.vue'
import SmartIcon from '@/components/common/SmartIcon.vue'
import StateView from '@/components/common/StateView.vue'
import { useRouter } from 'vue-router'
import { useAuth } from '@/composables/useAuth'
import { useChatStream } from '@/composables/useChatStream'
import { usePermission } from '@/composables/usePermission'
import { usePoints } from '@/composables/usePoints'
import { useServerSpeechInput } from '@/composables/useServerSpeechInput'
import { useSpeechInput } from '@/composables/useSpeechInput'
import { useTutorSpeech } from '@/composables/useTutorSpeech'
import { SUGGESTED_PROMPTS } from '@/types'
import { MECH_CATEGORIES, MECH_KNOWLEDGE } from '@/data/mechKnowledge'
import { formatDate } from '@/utils/format'
import { abortActiveReply, createTutorReply, llmConfigured } from '@/utils/tutorEngine'

const pickRandomPrompts = (prompts, count) => {
  const shuffled = [...prompts]
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1))
    const current = shuffled[index]
    shuffled[index] = shuffled[swapIndex]
    shuffled[swapIndex] = current
  }
  return shuffled.slice(0, count)
}

const router = useRouter()
const { profile, guestQuotaLeft, consumeGuestQuota, logout } = useAuth()
const { isStudent, isGuest } = usePermission()
const { freeLeftToday, chatQuota, tryConsumeChat, refreshPoints } = usePoints()
const { streaming, pushLines, cancel } = useChatStream()
const suggestedPrompts = ref(pickRandomPrompts(SUGGESTED_PROMPTS, 3))
const {
  voiceReply,
  speaking,
  loadingSpeech,
  setVoiceReply,
  speak,
  speakIfEnabled,
  stop: stopSpeech,
} = useTutorSpeech()

const loading = ref(true)
const error = ref('')
const conversations = ref([])
const messages = ref([])
const cases = ref([])
const activeId = ref(null)
const input = ref('')
const inputRef = ref(null)
const sending = ref(false)
const waiting = ref(false)
const msgLoading = ref(false)
const listRef = ref(null)
const caseMap = computed(() => Object.fromEntries(cases.value.map((item) => [item.id, item])))
const teacherSubtitle = '教师可预览小智问答效果'

/** 知识分类快捷入口：中国传统机械 + 西方经典机械（点击直接提问） */
const mechCategories = Object.values(MECH_CATEGORIES)
const mechByCategory = (key) => MECH_KNOWLEDGE.filter((item) => item.category === key)
const askMech = (item) => send(`请讲一讲「${item.name}」的机械原理`)
/** 额度数字变化时轻脉冲 */
const freePulse = ref(false)
const quotaPulse = ref(false)
const guestPulse = ref(false)
let freePulseTimer = 0
let quotaPulseTimer = 0
let guestPulseTimer = 0

/** 语音输入开始前的文本，识别结果追加在其后 */
let voiceBaseText = ''
const applyVoiceText = (text) => {
  input.value = text ? `${voiceBaseText}${text}` : voiceBaseText
}
const {
  supported: speechInputReady,
  listening: speechListening,
  interimText: speechInterim,
  start: startSpeechInput,
  stop: stopSpeechInput,
  abort: abortSpeechInput,
} = useSpeechInput({ onUpdate: applyVoiceText, onComplete: (text) => autoSendVoice(text) })
const serverSpeech = useServerSpeechInput({
  onUpdate: applyVoiceText,
  onComplete: (text) => autoSendVoice(text),
})

/** 本机代理可用（百度或本地模型）时走服务端识别，否则回退浏览器 Web Speech */
const voiceMode = computed(() => (serverSpeech.ready.value ? 'server' : 'browser'))
const voiceReady = computed(() =>
  voiceMode.value === 'server' ? serverSpeech.ready.value : speechInputReady.value,
)
const voiceListening = computed(() =>
  voiceMode.value === 'server' ? serverSpeech.listening.value : speechListening.value,
)
const voiceTranscribing = computed(
  () => voiceMode.value === 'server' && serverSpeech.transcribing.value,
)
const voiceSeconds = computed(() => Math.floor(serverSpeech.seconds.value))
const voiceProviderLabel = computed(() =>
  serverSpeech.provider.value === 'baidu'
    ? '百度'
    : serverSpeech.provider.value === 'sherpa'
      ? '本地模型'
      : '',
)

/* ---- 多模态：图片输入 ---- */
const MAX_IMAGES = 2
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const visionReady = ref(false)
const visionModel = ref('')
const attachments = ref([])
const readingImage = ref(false)
const fileInputRef = ref(null)

const checkVision = async () => {
  try {
    const response = await fetch('/llm/vision/status')
    const data = await response.json().catch(() => ({}))
    visionReady.value = Boolean(data.enabled)
    visionModel.value = data.model || ''
  } catch {
    visionReady.value = false
    visionModel.value = ''
  }
}

const pickImages = () => {
  fileInputRef.value?.click()
}

/** 压缩到最长边 1280px 的 JPEG，控制请求体大小 */
const compressImage = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const img = new Image()
      img.onload = () => {
        const maxEdge = 1280
        const scale = Math.min(1, maxEdge / Math.max(img.width, img.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(img.width * scale))
        canvas.height = Math.max(1, Math.round(img.height * scale))
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
        resolve(canvas.toDataURL('image/jpeg', 0.82))
      }
      img.onerror = () => reject(new Error('图片读取失败'))
      img.src = reader.result
    }
    reader.onerror = () => reject(new Error('图片读取失败'))
    reader.readAsDataURL(file)
  })

const onPickImages = async (event) => {
  const files = Array.from(event.target.files || [])
  event.target.value = ''
  if (!files.length) return
  const room = MAX_IMAGES - attachments.value.length
  if (room <= 0) {
    ElMessage.warning(`一次最多附 ${MAX_IMAGES} 张图片`)
    return
  }
  readingImage.value = true
  try {
    for (const file of files.slice(0, room)) {
      if (!file.type.startsWith('image/')) {
        ElMessage.warning('仅支持 png / jpg / webp 图片')
        continue
      }
      if (file.size > MAX_IMAGE_BYTES) {
        ElMessage.warning('单张图片不要超过 8MB')
        continue
      }
      const url = await compressImage(file)
      if (url.length > 3.5 * 1024 * 1024) {
        ElMessage.warning('图片压缩后仍过大，请换一张')
        continue
      }
      attachments.value = [
        ...attachments.value,
        { id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, url },
      ]
    }
  } catch (error) {
    ElMessage.warning(error.message || '图片处理失败')
  } finally {
    readingImage.value = false
  }
}

const removeAttachment = (id) => {
  attachments.value = attachments.value.filter((item) => item.id !== id)
}

watch(freeLeftToday, () => {
  if (!isStudent.value) return
  freePulse.value = true
  window.clearTimeout(freePulseTimer)
  freePulseTimer = window.setTimeout(() => {
    freePulse.value = false
  }, 650)
})

watch(chatQuota, () => {
  if (!isStudent.value) return
  quotaPulse.value = true
  window.clearTimeout(quotaPulseTimer)
  quotaPulseTimer = window.setTimeout(() => {
    quotaPulse.value = false
  }, 650)
})

watch(guestQuotaLeft, () => {
  if (!isGuest.value) return
  guestPulse.value = true
  window.clearTimeout(guestPulseTimer)
  guestPulseTimer = window.setTimeout(() => {
    guestPulse.value = false
  }, 650)
})

const scrollBottom = async () => {
  await nextTick()
  if (listRef.value) listRef.value.scrollTop = listRef.value.scrollHeight
}

const loadConversations = async () => {
  conversations.value = await fetchConversations(profile.value.id)
  if (!activeId.value && conversations.value.length) {
    activeId.value = conversations.value[0].id
  }
}

const loadMessages = async () => {
  if (!activeId.value) {
    messages.value = []
    return
  }
  msgLoading.value = true
  try {
    messages.value = await fetchMessages(activeId.value)
    await scrollBottom()
  } finally {
    msgLoading.value = false
  }
}

const bootstrap = async () => {
  loading.value = true
  error.value = ''
  try {
    const caseRes = await fetchCases()
    cases.value = caseRes.list
    await loadConversations()
    await loadMessages()
  } catch (err) {
    error.value = err.userMessage || '助教数据加载失败'
  } finally {
    loading.value = false
  }
}

const selectConversation = async (id) => {
  if (streaming.value || sending.value || waiting.value) return
  activeId.value = id
  await loadMessages()
}

const createNew = async () => {
  if (sending.value || waiting.value) return
  const now = new Date().toISOString()
  const created = await createConversation({
    userId: profile.value.id,
    title: '新的仿生设计问答',
    createdAt: now,
    updatedAt: now,
  })
  conversations.value = [created, ...conversations.value]
  activeId.value = created.id
  messages.value = []
}

const isPersistId = (id) => typeof id === 'number' || (typeof id === 'string' && /^\d+$/.test(id))

const clearAllSessions = async () => {
  if (!conversations.value.length || sending.value || streaming.value || waiting.value) return
  try {
    await ElMessageBox.confirm('将删除全部会话及消息，且不可恢复。确认清空？', '清空全部会话', {
      type: 'warning',
      confirmButtonText: '全部清空',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  // 清空以本地状态为准；删除请求静默失败，绝不弹出「服务器异常」
  cancel()
  stopSpeech()
  waiting.value = false
  const list = [...conversations.value]
  conversations.value = []
  messages.value = []
  activeId.value = null
  ElMessage.success('已清空全部会话')
  for (const conv of list) {
    const msgs = await fetchMessages(conv.id, { silent: true }).catch(() => [])
    const msgIds = msgs.map((item) => item.id).filter(isPersistId)
    await Promise.allSettled(msgIds.map((id) => removeMessage(id, { silent: true })))
    if (isPersistId(conv.id)) {
      await removeConversation(conv.id, { silent: true }).catch(() => null)
    }
  }
}

const ensureConversation = async (question) => {
  if (activeId.value) return activeId.value
  const now = new Date().toISOString()
  const created = await createConversation({
    userId: profile.value.id,
    title: question.slice(0, 18) || '新的仿生设计问答',
    createdAt: now,
    updatedAt: now,
  })
  conversations.value = [created, ...conversations.value]
  activeId.value = created.id
  return created.id
}

/** 不可变更新临时助手气泡，避免被并发 loadMessages 冲掉后找不到引用 */
const patchDraft = (draftId, partial) => {
  messages.value = messages.value.map((item) =>
    item.id === draftId ? { ...item, ...partial } : item,
  )
}

/* ---- 语音识别后自动发送：短暂撤销 / 修改窗口 ---- */
const VOICE_UNDO_SECONDS = 8
const voiceUndo = ref(null)
const voiceUndoSeconds = ref(0)
/** 发送序号：撤销后旧请求不再复位新一轮的状态 */
let activeSendToken = 0
let voiceUndoTimer = 0

const clearVoiceUndo = () => {
  window.clearInterval(voiceUndoTimer)
  voiceUndoTimer = 0
  voiceUndo.value = null
  voiceUndoSeconds.value = 0
}

const startVoiceUndo = (state) => {
  clearVoiceUndo()
  voiceUndo.value = state
  voiceUndoSeconds.value = VOICE_UNDO_SECONDS
  voiceUndoTimer = window.setInterval(() => {
    voiceUndoSeconds.value -= 1
    if (voiceUndoSeconds.value <= 0) clearVoiceUndo()
  }, 1000)
}

/** 撤销本次语音提问；edit=true 时把文本放回输入框继续修改 */
const undoVoiceSend = (edit = false) => {
  const state = voiceUndo.value
  if (!state) return
  state.cancelled = true
  clearVoiceUndo()
  cancel()
  abortActiveReply()
  stopSpeech()
  waiting.value = false
  sending.value = false
  activeSendToken += 1
  // 气泡可能已被落库后的真实 id 替换，两种 id 都要移除
  const removedIds = [state.userId, state.draftId, state.persistedUserId, state.persistedAssistantId]
  messages.value = messages.value.filter((item) => !removedIds.includes(item.id))
  if (state.persistedUserId) {
    removeMessage(state.persistedUserId, { silent: true }).catch(() => null)
  }
  if (state.persistedAssistantId) {
    removeMessage(state.persistedAssistantId, { silent: true }).catch(() => null)
  }
  if (state.createdConversation) {
    conversations.value = conversations.value.filter((item) => item.id !== state.conversationId)
    if (activeId.value === state.conversationId) activeId.value = null
    if (isPersistId(state.conversationId)) {
      removeConversation(state.conversationId, { silent: true }).catch(() => null)
    }
  }
  input.value = edit ? state.text : ''
  if (edit) nextTick(() => inputRef.value?.focus())
}

/** 一次语音识别结束时自动发送；识别为空或忙时保持原样 */
const autoSendVoice = () => {
  if (sending.value || streaming.value || waiting.value) return
  const text = input.value.trim()
  if (!text) return
  send(text, { voice: true })
}

/** 游客额度用尽：引导登录 */
const promptGuestLogin = async () => {
  try {
    await ElMessageBox.confirm(
      '游客免费提问次数已用完。登录学生账号即可无限提问，并解锁案例库、商城与学习档案。',
      '需登录后继续提问',
      {
        type: 'warning',
        confirmButtonText: '去登录',
        cancelButtonText: '暂不',
      },
    )
    // 退出游客会话再跳登录页，登录后回到助教
    await logout('/login?redirect=/learn/tutor')
  } catch {
    /* 留在本页 */
  }
}

const send = async (preset = '', options = {}) => {
  const voice = Boolean(options.voice)
  // 结束语音输入（保留已识别文本，丢弃迟到结果）
  abortVoiceInput()
  // 兼容按钮事件误传：只接受字符串预设
  const presetText = typeof preset === 'string' ? preset : ''
  const text = (presetText || input.value).trim()
  const images = attachments.value.map((item) => item.url)
  if (!text && !images.length) return
  // 游客提问次数校验：额度用尽需登录
  if (isGuest.value && guestQuotaLeft.value <= 0) {
    await promptGuestLogin()
    return
  }
  // 若上次卡死，允许用户再次点击
  if (sending.value || streaming.value || waiting.value) {
    cancel()
    stopSpeech()
    sending.value = false
    waiting.value = false
  }
  sending.value = true
  const sendToken = ++activeSendToken
  const draftId = `tmp-${Date.now()}`
  try {
    if (isStudent.value && !isGuest.value) {
      await refreshPoints()
      const quota = await tryConsumeChat()
      if (!quota.ok) {
        ElMessage.warning({
          message: quota.reason || '问答次数不足，请先兑换小智问答次数',
          duration: 4200,
          showClose: true,
        })
        try {
          await ElMessageBox.confirm(
            `${quota.reason || '今日免费问答与已购额度均已用完。'}是否前往商城？`,
            '无法提问',
            { type: 'warning', confirmButtonText: '去商城', cancelButtonText: '知道了' },
          )
          router.push('/learn/rewards')
        } catch {
          /* 留在本页 */
        }
        return
      }
    }

    if (!cases.value.length) {
      try {
        const caseRes = await fetchCases()
        cases.value = caseRes.list || []
      } catch {
        /* 仍本地回答 */
      }
    }

    const hadConversation = Boolean(activeId.value)
    const conversationId = await ensureConversation(text || '图片提问')
    const now = new Date().toISOString()
    // 先上屏，避免接口慢时“点了没反应”
    const optimisticUser = {
      id: `tmp-user-${Date.now()}`,
      conversationId,
      role: 'user',
      content: text,
      images,
      refCaseId: null,
      createdAt: now,
    }
    const assistantDraft = {
      id: draftId,
      conversationId,
      role: 'assistant',
      content: '',
      refCaseId: null,
      refMechId: null,
      createdAt: new Date().toISOString(),
      pending: true,
      waiting: true,
    }
    messages.value = [...messages.value, optimisticUser, assistantDraft]
    input.value = ''
    attachments.value = []
    waiting.value = true
    // 语音识别后自动发送：给出短暂撤销/修改窗口
    const undoState = voice
      ? {
          text,
          cancelled: false,
          userId: optimisticUser.id,
          draftId,
          conversationId,
          createdConversation: !hadConversation,
          persistedUserId: null,
          persistedAssistantId: null,
        }
      : null
    if (undoState) startVoiceUndo(undoState)
    await scrollBottom()
    if (undoState?.cancelled) return

    const userMsg = await createMessage({
      conversationId,
      role: 'user',
      content: text,
      images,
      refCaseId: null,
      createdAt: now,
    })
    if (undoState?.cancelled) {
      removeMessage(userMsg.id, { silent: true }).catch(() => null)
      return
    }
    if (undoState) undoState.persistedUserId = userMsg.id
    messages.value = messages.value.map((item) =>
      item.id === optimisticUser.id ? { ...userMsg, images } : item,
    )
    // 游客提问成功，扣减一次额度
    if (isGuest.value) consumeGuestQuota()

    const MIN_WAIT_MS = 1500
    const waitStart = Date.now()
    // 取当前会话历史（排除刚上屏的临时消息与草稿），作为多轮上下文回传大模型
    const history = messages.value
      .filter((item) => !String(item.id).startsWith('tmp-'))
      .map((item) => ({ role: item.role, content: item.content }))
    const reply = await createTutorReply(text, cases.value, {
      conversationId,
      userId: profile.value.id,
      history,
      images,
    })
    if (undoState?.cancelled) return
    const waitLeft = MIN_WAIT_MS - (Date.now() - waitStart)
    if (waitLeft > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitLeft))
    }
    if (undoState?.cancelled) return
    if (reply.notice && reply.source === 'local' && (llmConfigured() || images.length)) {
      ElMessage.warning(reply.notice)
    }

    waiting.value = false
    // 若并发刷新冲掉了草稿，重新插入助手气泡
    if (!messages.value.some((item) => item.id === draftId)) {
      messages.value = [
        ...messages.value,
        {
          id: draftId,
          conversationId,
          role: 'assistant',
          content: '',
          refCaseId: reply.refCaseId,
          refMechId: reply.refMechId,
          createdAt: new Date().toISOString(),
          pending: true,
          waiting: false,
          notice: reply.notice || '',
        },
      ]
    } else {
      patchDraft(draftId, {
        waiting: false,
        refCaseId: reply.refCaseId,
        refMechId: reply.refMechId,
        notice: reply.notice || '',
      })
    }

    await pushLines(reply.content, (chunk) => {
      patchDraft(draftId, { content: chunk, waiting: false, pending: true })
      scrollBottom()
    })
    if (undoState?.cancelled) return
    patchDraft(draftId, { pending: false })

    const saved = await createMessage({
      conversationId,
      role: 'assistant',
      content: reply.content,
      refCaseId: reply.refCaseId,
      refMechId: reply.refMechId,
      createdAt: new Date().toISOString(),
    })
    if (undoState) undoState.persistedAssistantId = saved.id
    messages.value = messages.value.map((item) =>
      item.id === draftId ? { ...saved, notice: reply.notice || '' } : item,
    )

    speakIfEnabled(reply.content)

    const title = (text || '图片提问').slice(0, 18)
    await patchConversation(conversationId, { title, updatedAt: new Date().toISOString() })
    await loadConversations()
  } catch (err) {
    cancel()
    stopSpeech()
    waiting.value = false
    messages.value = messages.value.filter((item) => item.id !== draftId)
    ElMessage.error(err.userMessage || err.message || '发送失败')
  } finally {
    // 撤销后可能已开始新的提问，只有最新一次发送能复位状态
    if (sendToken === activeSendToken) sending.value = false
  }
}

const onToggleVoice = (on) => {
  setVoiceReply(on)
  if (on) ElMessage.success('已开启语音回答')
}

const replaySpeech = (content) => {
  if (!content) return
  speak(content)
}

/** 语音输入开关：开始前备份文本，识别结果追加其后 */
const toggleSpeechInput = async () => {
  if (voiceMode.value === 'server') {
    if (serverSpeech.listening.value) {
      await serverSpeech.stop()
      return
    }
    if (serverSpeech.transcribing.value) return
    if (sending.value || streaming.value || waiting.value) return
    stopSpeech()
    const base = input.value.trim()
    voiceBaseText = base ? `${base}${/[，。！？；,.!?;\s]$/.test(base) ? '' : '，'}` : ''
    if (!(await serverSpeech.start())) voiceBaseText = ''
    return
  }
  if (speechListening.value) {
    stopSpeechInput()
    return
  }
  if (sending.value || streaming.value || waiting.value) return
  // 避免把小智的朗读声录回输入框
  stopSpeech()
  const base = input.value.trim()
  voiceBaseText = base ? `${base}${/[，。！？；,.!?;\s]$/.test(base) ? '' : '，'}` : ''
  if (!startSpeechInput()) voiceBaseText = ''
}

/** 同时中止两种识别引擎 */
const abortVoiceInput = () => {
  abortSpeechInput()
  serverSpeech.abort()
}

watch(activeId, () => {
  // 发送过程中禁止刷新消息，否则会冲掉临时助手气泡导致“没反应”
  if (loading.value || sending.value || waiting.value || streaming.value) return
  loadMessages()
})

onMounted(() => {
  bootstrap()
  if (!isGuest.value) refreshPoints()
  serverSpeech.check()
  checkVision()
})

onUnmounted(() => {
  window.clearTimeout(freePulseTimer)
  window.clearTimeout(quotaPulseTimer)
  window.clearTimeout(guestPulseTimer)
  window.clearInterval(voiceUndoTimer)
  abortActiveReply()
  abortVoiceInput()
  stopSpeech()
})
</script>

<template>
  <div class="flex h-[calc(100vh-3.5rem-2.5rem)] min-h-[480px] flex-col">
    <header class="tutor-page-header relative -mt-2 mb-4">
      <div class="flex items-center justify-between gap-3">
        <div class="w-[7.5rem] shrink-0" aria-hidden="true" />
        <h1 class="tutor-page-title flex min-w-0 flex-1 items-center justify-center gap-2 text-xl font-semibold tracking-wide text-paper md:text-2xl">
          <SmartIcon name="tutor" :size="28" class="tutor-title-icon shrink-0 text-teal" />
          <span>「小智」助教</span>
        </h1>
        <div class="flex w-[7.5rem] shrink-0 flex-wrap items-center justify-end gap-2">
          <el-switch
            :model-value="voiceReply"
            inline-prompt
            active-text="语音"
            inactive-text="静音"
            @change="onToggleVoice"
          />
          <el-button
            v-if="speaking || loadingSpeech"
            size="small"
            plain
            :icon="VideoPause"
            @click="stopSpeech"
          >
            停止
          </el-button>
        </div>
      </div>
      <p v-if="isGuest" class="tutor-quota-line mt-2 text-center text-sm text-mist">
        游客体验模式，剩余免费提问
        <span class="tutor-quota-num is-free" :class="{ 'is-pulse': guestPulse }">{{ guestQuotaLeft }}</span>
        次
        <template v-if="guestQuotaLeft <= 0">（提问需登录）</template>
      </p>
      <p v-else-if="isStudent" class="tutor-quota-line mt-2 text-center text-sm text-mist">
        今日免费剩余
        <span class="tutor-quota-num is-free" :class="{ 'is-pulse': freePulse }">{{ freeLeftToday }}</span>
        次 （目前学习积分可兑换
        <span class="tutor-quota-num is-pack" :class="{ 'is-pulse': quotaPulse }">{{ chatQuota }}</span>
        次）
      </p>
      <p v-else class="mt-2 text-center text-sm text-mist">{{ teacherSubtitle }}</p>
    </header>

    <StateView :loading="loading" :error="error" @retry="bootstrap">
      <template #loading>
        <div class="bio-card h-96 p-5"><el-skeleton animated :rows="8" /></div>
      </template>

      <div class="bio-card grid min-h-0 flex-1 grid-rows-[auto_1fr] overflow-hidden lg:h-[calc(100vh-3.5rem-7rem)] lg:grid-cols-[220px_1fr] lg:grid-rows-1">
        <aside class="flex min-h-0 flex-col border-b border-[color:var(--bio-line)] p-3 lg:border-b-0 lg:border-r">
          <div class="mb-3 flex gap-2">
            <el-button type="primary" class="flex-1" :icon="Plus" :disabled="sending || streaming || waiting" @click="createNew">
              新建
            </el-button>
            <el-button
              :icon="Delete"
              :disabled="!conversations.length || sending || streaming || waiting"
              @click="clearAllSessions"
            >
              清空
            </el-button>
          </div>
          <div class="min-h-0 flex-1 space-y-1 overflow-y-auto">
            <button
              v-for="item in conversations"
              :key="item.id"
              type="button"
              class="nav-link w-full !items-start !py-2 text-left"
              :class="{ active: item.id === activeId }"
              @click="selectConversation(item.id)"
            >
              <span class="block truncate text-sm">{{ item.title }}</span>
              <span class="mt-1 block text-xs text-mist">{{ formatDate(item.updatedAt) }}</span>
            </button>
            <p v-if="!conversations.length" class="px-2 py-6 text-center text-sm text-mist">还没有会话，直接提问即可创建。</p>
          </div>
        </aside>

        <section class="flex min-h-0 flex-col overflow-hidden">
          <div ref="listRef" class="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
            <div v-if="msgLoading" class="py-8"><el-skeleton animated :rows="4" /></div>
            <template v-else-if="messages.length">
              <div
                v-for="msg in messages"
                :key="msg.id"
                class="flex"
                :class="msg.role === 'user' ? 'justify-end' : 'justify-start'"
              >
                <div
                  class="max-w-[92%] rounded-2xl px-4 py-3 text-sm leading-7 md:max-w-[75%]"
                  :class="msg.role === 'user' ? 'tutor-bubble-user' : 'bg-ink/60 text-paper/95'"
                >
                  <div v-if="msg.waiting" class="typing-dots" aria-label="正在思考">
                    <span /><span /><span />
                  </div>
                  <template v-else>
                    <div v-if="msg.images?.length" class="mb-2 flex flex-wrap gap-2">
                      <el-image
                        v-for="(src, index) in msg.images"
                        :key="`${msg.id}-img-${index}`"
                        :src="src"
                        :preview-src-list="msg.images"
                        :initial-index="index"
                        preview-teleported
                        fit="cover"
                        class="h-24 w-24 rounded-lg border border-[color:var(--bio-line)]"
                      />
                    </div>
                    <p class="tutor-stream-text whitespace-pre-wrap">
                      <span>{{ msg.content }}</span><span
                        v-if="msg.pending || (streaming && String(msg.id).startsWith('tmp-'))"
                        class="tutor-caret"
                        aria-hidden="true"
                      />
                    </p>
                    <p v-if="msg.notice" class="mt-2 text-xs text-mist">{{ msg.notice }}</p>
                    <CaseRefCard v-if="msg.refCaseId && caseMap[msg.refCaseId]" :item="caseMap[msg.refCaseId]" />
                    <MechModel3D v-if="msg.refMechId" :mech-id="msg.refMechId" />
                    <button
                      v-if="msg.role === 'assistant' && msg.content && !msg.pending && !msg.waiting"
                      type="button"
                      class="tutor-speak-btn mt-2 inline-flex items-center gap-1 text-xs text-teal hover:underline"
                      :disabled="loadingSpeech"
                      @click="replaySpeech(msg.content)"
                    >
                      <el-icon :size="14"><Headset /></el-icon>
                      {{ loadingSpeech || speaking ? '朗读中…' : '语音朗读' }}
                    </button>
                  </template>
                </div>
              </div>
            </template>
            <div v-else class="py-8 text-center">
              <p class="text-sm text-mist">从仿生机理或经典机械结构问起。可以点下面的示例，或直接描述你的工况约束。</p>
              <p
                v-if="isGuest"
                class="mx-auto mt-3 max-w-xl rounded-lg border border-teal/30 bg-teal/10 px-3 py-2 text-xs leading-5 text-teal"
              >
                游客可免费体验 3 次提问，建议先试下面这些经典问题，或点「经典机械结构知识库」里的结构名。
              </p>
              <div class="mx-auto mt-4 flex w-full max-w-xl flex-col items-stretch gap-2">
                <el-button
                  v-for="prompt in suggestedPrompts"
                  :key="prompt"
                  class="tutor-suggest-btn !ml-0 w-full justify-start whitespace-normal !h-auto py-2.5 text-left"
                  size="small"
                  plain
                  :disabled="sending || waiting"
                  @click.stop="send(String(prompt))"
                >
                  {{ prompt }}
                </el-button>
              </div>

              <!-- 知识分类快捷入口：中国传统机械 + 西方经典机械 -->
              <div class="mx-auto mt-6 w-full max-w-xl text-left">
                <p class="mb-2 flex items-center gap-2 text-xs font-medium tracking-wide text-mist">
                  <span class="h-px flex-1 bg-[color:var(--bio-line)]" />
                  经典机械结构知识库
                  <span class="h-px flex-1 bg-[color:var(--bio-line)]" />
                </p>
                <div class="grid gap-3 sm:grid-cols-2">
                  <div
                    v-for="cat in mechCategories"
                    :key="cat.key"
                    class="rounded-xl border border-[color:var(--bio-line)] bg-ink/40 p-3"
                  >
                    <p class="mb-2 flex items-center gap-2 text-sm font-semibold text-paper">
                      <span
                        class="inline-block h-2.5 w-2.5 rounded-full"
                        :style="{ background: cat.color, boxShadow: `0 0 8px ${cat.color}` }"
                        aria-hidden="true"
                      />
                      {{ cat.label }}
                    </p>
                    <p class="mb-2 text-xs leading-5 text-mist">{{ cat.hint }}</p>
                    <div class="flex flex-wrap gap-1.5">
                      <button
                        v-for="item in mechByCategory(cat.key)"
                        :key="item.id"
                        type="button"
                        class="rounded-full border border-[color:var(--bio-line)] px-2.5 py-1 text-xs text-paper/80 transition-colors hover:border-teal/60 hover:text-teal"
                        :disabled="sending || waiting"
                        @click="askMech(item)"
                      >
                        {{ item.name }}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="shrink-0 border-t border-[color:var(--bio-line)] p-3">
            <div
              v-if="voiceUndo"
              class="mb-2 flex items-center gap-2 rounded-lg border border-teal/40 bg-teal/10 px-3 py-2 text-xs text-teal"
            >
              <span class="tutor-mic-dot inline-block shrink-0" aria-hidden="true" />
              <span class="min-w-0 flex-1 truncate">
                语音提问已直接发送，{{ voiceUndoSeconds }}s 内可撤销或修改
              </span>
              <el-button size="small" text @click="undoVoiceSend(false)">撤销</el-button>
              <el-button size="small" text type="primary" @click="undoVoiceSend(true)">修改</el-button>
            </div>
            <div class="mb-2 flex min-h-[1.5rem] items-center justify-between gap-3">
              <p class="min-w-0 flex-1 truncate text-xs text-mist">
                <template v-if="voiceListening">
                  <span class="tutor-mic-dot mr-1.5 inline-block align-middle" aria-hidden="true" />
                  <template v-if="voiceMode === 'server'">
                    正在录音 {{ voiceSeconds }}s，再次点击结束
                  </template>
                  <template v-else>
                    正在聆听<span v-if="speechInterim">：{{ speechInterim }}</span><span v-else>…请说普通话</span>
                  </template>
                </template>
                <template v-else-if="voiceTranscribing">正在识别语音…</template>
                <template v-else-if="!voiceReady">未启用语音识别：缺少本地模型或百度 Key</template>
                <template v-else>
                  Enter 发送 · Shift+Enter 换行 · 语音输入后自动发送<span v-if="voiceMode === 'server'">（{{ voiceProviderLabel }}）</span>
                </template>
              </p>
              <div class="flex shrink-0 items-center gap-2">
                <el-tooltip
                  :content="visionReady ? `图片理解（${visionModel}）` : '未配置视觉模型：可添加图片，但暂不解析'"
                  placement="top"
                >
                  <span class="inline-flex">
                    <el-button
                      size="small"
                      plain
                      :icon="Picture"
                      :loading="readingImage"
                      :disabled="attachments.length >= MAX_IMAGES || sending || streaming || waiting"
                      @click="pickImages"
                    >
                      图片
                    </el-button>
                  </span>
                </el-tooltip>
                <el-button
                  size="small"
                  plain
                  class="tutor-mic-btn shrink-0"
                  :class="{ 'is-listening': voiceListening }"
                  :type="voiceListening ? 'danger' : 'default'"
                  :icon="voiceListening ? Mute : Microphone"
                  :disabled="!voiceReady || voiceTranscribing || sending || streaming || waiting"
                  @click="toggleSpeechInput"
                >
                  {{ voiceListening ? '停止' : voiceTranscribing ? '识别中' : '语音输入' }}
                </el-button>
              </div>
            </div>
            <input
              ref="fileInputRef"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              class="hidden"
              @change="onPickImages"
            />
            <div v-if="attachments.length" class="mb-2 flex flex-wrap gap-2">
              <div
                v-for="item in attachments"
                :key="item.id"
                class="relative h-20 w-20 overflow-hidden rounded-lg border border-[color:var(--bio-line)]"
              >
                <img :src="item.url" alt="待发送图片" class="h-full w-full object-cover" />
                <button
                  type="button"
                  class="attachment-remove absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-paper"
                  aria-label="移除图片"
                  @click="removeAttachment(item.id)"
                >
                  <el-icon :size="12"><Delete /></el-icon>
                </button>
              </div>
            </div>
            <div class="flex gap-2">
              <el-input
                ref="inputRef"
                v-model="input"
                type="textarea"
                :rows="4"
                resize="none"
                :readonly="voiceListening || voiceTranscribing"
                placeholder="例如：潮湿车间里，干黏附足还能否做主承载？"
                @keydown.enter.exact.prevent="send()"
              />
              <el-button
                type="primary"
                class="btn-accent self-stretch !h-auto px-4"
                :loading="sending || streaming || waiting"
                :icon="Promotion"
                @click="send()"
              >
                发送
              </el-button>
            </div>
          </div>
        </section>
      </div>
    </StateView>
  </div>
</template>
