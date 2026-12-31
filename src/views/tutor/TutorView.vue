<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { Delete, Headset, Microphone, Mute, Picture, Plus, Promotion, VideoPause } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { fetchCases } from '@/api/case'
import { ensureGuestSession } from '@/api/auth'
import { precheckTutorInput } from '@/api/safety'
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
import { renderMarkdown, stripMarkdownForSpeech } from '@/utils/markdown'
import { abortActiveReply, createTutorReply, llmConfigured } from '@/utils/tutorEngine'
import { ttsConfigured } from '@/utils/ttsEngine'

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
const { freeLeftToday, tryConsumeChat, refreshPoints } = usePoints()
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
/** 知识库快捷入口：中西两端每次各随机抽选 6–9 个，避免每次打开都一样 */
const pickMechByCategory = () => {
  const map = {}
  for (const cat of mechCategories) {
    const pool = MECH_KNOWLEDGE.filter((item) => item.category === cat.key)
    const count = Math.min(
      pool.length,
      6 + Math.floor(Math.random() * 4), // 6 / 7 / 8 / 9
    )
    map[cat.key] = pickRandomPrompts(pool, count)
  }
  return map
}
const mechPicks = ref(pickMechByCategory())
const mechByCategory = (key) => mechPicks.value[key] || []
const askMech = (item) => send(`请讲一讲「${item.name}」的机械原理`)
/** 额度数字变化时轻脉冲 */
const freePulse = ref(false)
const guestPulse = ref(false)
let freePulseTimer = 0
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
    const response = await fetch('/api/ai/vision/status')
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
  try {
    conversations.value = await fetchConversations(profile.value.id)
  } catch (err) {
    // 游客无有效匿名身份时按空会话处理，不阻断助教可用性
    if (!isGuest.value) throw err
    conversations.value = []
  }
  if (!activeId.value && conversations.value.length) {
    activeId.value = conversations.value[0].id
  }
}

/** 会话列表按 updatedAt 倒序（与服务端 _sort=updatedAt&_order=desc 保持一致） */
const sortConversations = (list) =>
  [...list].sort((a, b) => {
    const av = a?.updatedAt || ''
    const bv = b?.updatedAt || ''
    if (av === bv) return 0
    return av > bv ? -1 : 1
  })

/**
 * 用服务端返回的最新会话行就地更新列表，省掉一次整表拉取。
 * 行字段结构与 createConversation 返回保持一致，并保持 updatedAt 倒序。
 */
const applyConversationUpdate = (row, fallbackId) => {
  if (!row) return
  const key = row.id != null ? String(row.id) : String(fallbackId)
  let index = conversations.value.findIndex((item) => String(item.id) === key)
  if (index === -1 && fallbackId != null) {
    index = conversations.value.findIndex((item) => String(item.id) === String(fallbackId))
  }
  if (index === -1) {
    // 本地列表缺失该会话（理论上不会发生），补一条并保持倒序
    conversations.value = sortConversations([{ ...row, id: fallbackId ?? row.id }, ...conversations.value])
    return
  }
  const next = [...conversations.value]
  // 保留列表原有的 id 类型，避免与 activeId 的比较失效
  next[index] = { ...next[index], ...row, id: next[index].id }
  conversations.value = sortConversations(next)
}

/** 同一会话的并发拉取只发一次请求（切换会话时主动加载与 activeId 监听会同时触发） */
let msgRequest = null
let msgRequestId = null

const loadMessages = async () => {
  const targetId = activeId.value
  if (!targetId) {
    messages.value = []
    return
  }
  if (!msgRequest || msgRequestId !== targetId) {
    const request = (async () => {
      msgLoading.value = true
      try {
        messages.value = await fetchMessages(targetId)
        await scrollBottom()
      } finally {
        msgLoading.value = false
      }
    })()
    msgRequestId = targetId
    msgRequest = request
    // 请求结束后释放缓存位；被更新的请求接管时不影响新请求
    const release = () => {
      if (msgRequest === request) {
        msgRequest = null
        msgRequestId = null
      }
    }
    request.then(release, release)
  }
  await msgRequest
}

const bootstrap = async () => {
  loading.value = true
  error.value = ''
  try {
    // 案例库与身份/会话互不依赖，并行拉取以减少串行往返
    const casesPromise = fetchCases().then((caseRes) => {
      cases.value = caseRes.list
    })
    // 游客先确保匿名身份（服务端按身份隔离会话并带 TTL），再拉取本人会话
    const sessionPromise = (async () => {
      if (isGuest.value) await ensureGuestSession().catch(() => null)
      await loadConversations()
    })()
    // 任一分支失败即中断加载；案例库错误优先展示，与原串行顺序一致
    const [casesResult, sessionResult] = await Promise.allSettled([
      casesPromise,
      sessionPromise,
    ])
    if (casesResult.status === 'rejected') throw casesResult.reason
    if (sessionResult.status === 'rejected') throw sessionResult.reason
    // 消息列表依赖 loadConversations 之后的 activeId，保持在会话加载之后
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
  mechPicks.value = pickMechByCategory()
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
  mechPicks.value = pickMechByCategory()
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
  const payload = {
    userId: profile.value.id,
    title: question.slice(0, 18) || '新的仿生设计问答',
    createdAt: now,
    updatedAt: now,
  }
  try {
    const created = await createConversation(payload)
    conversations.value = [created, ...conversations.value]
    activeId.value = created.id
    return created.id
  } catch (err) {
    // 游客未取得匿名身份时降级为本地会话：问答照常可用，仅不落库
    if (!isGuest.value) throw err
    const localId = `guest-local-${Date.now()}`
    conversations.value = [{ ...payload, id: localId }, ...conversations.value]
    activeId.value = localId
    return localId
  }
}

/** 消息落库：游客降级会话下失败时仅保留前端气泡，不中断本次问答 */
const persistMessage = async (payload) => {
  try {
    return await createMessage(payload)
  } catch (err) {
    if (!isGuest.value) throw err
    return { ...payload, id: `tmp-local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` }
  }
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
  let text = (presetText || input.value).trim()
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
    // ---- 前置安全预检：文本 / 语音转写结果 / 图片进入业务逻辑与大模型前先由安全审查模型判定 ----
    // 高风险直接拦截并给出友好提示（不扣额度、不落库）；中风险脱敏后继续；预检失败或超时按拒绝处理
    const pre = await precheckTutorInput({ text, images })
    if (sendToken !== activeSendToken) return
    if (!pre.allowed) {
      sending.value = false
      if (pre.action === 'block') {
        input.value = ''
        attachments.value = []
        if (fileInputRef.value) fileInputRef.value.value = ''
      }
      const isOffTopic = pre.action === 'off_topic'
      try {
        await ElMessageBox.alert(
          pre.message || (isOffTopic ? '这个问题不在小智的解答范围内。' : '本次输入未通过安全预检，已拦截。'),
          isOffTopic ? '小智提示' : '安全提示',
          { type: isOffTopic ? 'info' : 'warning', confirmButtonText: '知道了' },
        )
      } catch {
        /* 用户关闭弹窗 */
      }
      return
    }
    if (pre.action === 'sanitize' && typeof pre.text === 'string' && pre.text && pre.text !== text) {
      text = pre.text
      ElMessage({ type: 'info', message: '为保护隐私，已对输入中的敏感信息脱敏', duration: 2800 })
    }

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

    const userMsg = await persistMessage({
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
      safetyTicket: pre.ticket || '',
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

    const saved = await persistMessage({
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

    speakIfEnabled(stripMarkdownForSpeech(reply.content))

    const title = (text || '图片提问').slice(0, 18)
    // 游客降级会话仅存在于前端；改标题失败不中断本次问答
    if (String(conversationId).startsWith('guest-local-')) {
      const local = conversations.value.find((item) => item.id === conversationId)
      if (local) local.title = title
      // 降级会话未落库，服务端列表仍是唯一事实来源，保持原有刷新行为
      await loadConversations()
    } else {
      try {
        const patched = await patchConversation(conversationId, {
          title,
          updatedAt: new Date().toISOString(),
        })
        // PATCH 已返回最新会话行，就地更新列表并保持 updatedAt 倒序，省掉一次整表拉取
        applyConversationUpdate(patched, conversationId)
      } catch (err) {
        if (!isGuest.value) throw err
        // 游客改标题失败：仍按原有逻辑整表刷新
        await loadConversations()
      }
    }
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
  if (on) {
    ElMessage.success(
      ttsConfigured()
        ? '已开启语音回答：优先微软晓晓等神经女声，语速偏快'
        : '已开启语音回答',
    )
  }
}

const assistantHtml = (content, withCaret) =>
  renderMarkdown(content) + (withCaret ? '<span class="tutor-caret" aria-hidden="true"></span>' : '')

const replaySpeech = (content) => {
  const clean = stripMarkdownForSpeech(content)
  if (!clean) return
  speak(clean)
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
  window.clearTimeout(guestPulseTimer)
  window.clearInterval(voiceUndoTimer)
  abortActiveReply()
  abortVoiceInput()
  stopSpeech()
})
</script>

<template>
  <div class="tutor-shell flex h-[calc(100vh-3.5rem-2.5rem)] min-h-[520px] flex-col gap-3">
    <!-- 页头：标题 + 额度 + 语音开关（左对齐，不再用三等分占位） -->
    <header class="tutor-head">
      <div class="tutor-head__main">
        <div class="tutor-head__title-row">
          <span class="tutor-head__badge" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none">
              <rect x="4" y="5" width="16" height="12" rx="3" stroke="#ffffff" stroke-width="1.7" />
              <path d="M9 21h6M12 17v4" stroke="#ffffff" stroke-width="1.7" stroke-linecap="round" />
              <circle cx="9" cy="11" r="1.3" fill="#cfe8ff" />
              <circle cx="15" cy="11" r="1.3" fill="#ffffff" />
              <path d="M10.2 13.2c.8.7 2.8.7 3.6 0" stroke="#cfe8ff" stroke-width="1.4" stroke-linecap="round" />
            </svg>
          </span>
          <h1 class="tutor-head__title">「小智」AI</h1>
        </div>
        <p v-if="isGuest" class="tutor-quota-line tutor-head__sub">
          游客体验 · 剩余免费提问
          <span class="tutor-quota-num is-free" :class="{ 'is-pulse': guestPulse }">{{ guestQuotaLeft }}</span>
          次
          <template v-if="guestQuotaLeft <= 0">（提问需登录）</template>
        </p>
        <p v-else-if="isStudent" class="tutor-quota-line tutor-head__sub">
          今日免费剩余
          <span class="tutor-quota-num is-free" :class="{ 'is-pulse': freePulse }">{{ freeLeftToday }}</span>
          次 · <span title="积分可在商城兑换 AI 问答次数">积分可兑换</span>
        </p>
        <p v-else class="tutor-head__sub">{{ teacherSubtitle }}</p>
      </div>
      <div class="tutor-head__right">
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
    </header>

    <StateView :loading="loading" :error="error" @retry="bootstrap">
      <template #loading>
        <div class="bio-card h-96 p-5"><el-skeleton animated :rows="8" /></div>
      </template>

      <div class="tutor-board">
        <!-- 左侧：会话列表 -->
        <aside class="tutor-side">
          <div class="tutor-side__actions">
            <el-button
              type="primary"
              class="btn-accent tutor-new-btn"
              :icon="Plus"
              :disabled="sending || streaming || waiting"
              @click="createNew"
            >
              新建对话
            </el-button>
            <el-tooltip content="清空全部会话" placement="top">
              <span>
                <el-button
                  class="tutor-clear-btn"
                  :icon="Delete"
                  circle
                  plain
                  :disabled="!conversations.length || sending || streaming || waiting"
                  aria-label="清空全部会话"
                  @click="clearAllSessions"
                />
              </span>
            </el-tooltip>
          </div>
          <p class="tutor-side__label">最近会话</p>
          <div class="tutor-side__list">
            <button
              v-for="item in conversations"
              :key="item.id"
              type="button"
              class="tutor-conv"
              :class="{ active: item.id === activeId }"
              @click="selectConversation(item.id)"
            >
              <span class="tutor-conv__title">{{ item.title }}</span>
              <span class="tutor-conv__time">{{ formatDate(item.updatedAt) }}</span>
            </button>
            <p v-if="!conversations.length" class="tutor-side__empty">
              还没有会话，直接在右侧提问即可创建。
            </p>
          </div>
        </aside>

        <!-- 右侧：对话区 + 输入区 -->
        <section class="tutor-chat">
          <div ref="listRef" class="tutor-messages">
            <div v-if="msgLoading" class="py-8"><el-skeleton animated :rows="4" /></div>
            <template v-else-if="messages.length">
              <div
                v-for="msg in messages"
                :key="msg.id"
                class="tutor-row"
                :class="msg.role === 'user' ? 'is-user' : 'is-ai'"
              >
                <span v-if="msg.role !== 'user'" class="tutor-avatar" aria-hidden="true">
                  <img src="/media/mascot-base.png" alt="" draggable="false" />
                </span>
                <div class="tutor-bubble" :class="msg.role === 'user' ? 'tutor-bubble--user' : 'tutor-bubble--ai'">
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
                    <p v-if="msg.role === 'user'" class="tutor-stream-text whitespace-pre-wrap">
                      <span>{{ msg.content }}</span><span
                        v-if="msg.pending || (streaming && String(msg.id).startsWith('tmp-'))"
                        class="tutor-caret"
                        aria-hidden="true"
                      />
                    </p>
                    <div
                      v-else
                      class="tutor-md"
                      v-html="assistantHtml(msg.content, msg.pending || (streaming && String(msg.id).startsWith('tmp-')))"
                    ></div>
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

            <!-- 欢迎空态 -->
            <div v-else class="tutor-hello">
              <div class="tutor-hello__head">
                <img src="/media/mascot-base.png" alt="" class="tutor-hello__img" draggable="false" />
                <div>
                  <p class="tutor-hello__title">从仿生机理或经典机械结构问起</p>
                  <p class="tutor-hello__desc">可以点下面的示例，或直接描述你的工况约束；带图提问会由视觉模型解析结构与受力。</p>
                </div>
              </div>
              <p
                v-if="isGuest"
                class="tutor-hello__guest"
              >
                游客可免费体验 3 次提问，建议先试下面这些经典问题，或点「经典机械结构知识库」里的结构名。
              </p>
              <div class="tutor-hello__grid">
                <button
                  v-for="prompt in suggestedPrompts"
                  :key="prompt"
                  type="button"
                  class="tutor-suggest"
                  :disabled="sending || waiting"
                  @click.stop="send(String(prompt))"
                >
                  {{ prompt }}
                </button>
              </div>

              <!-- 知识分类快捷入口：中国传统机械 + 西方经典机械 -->
              <div class="tutor-knowledge">
                <p class="tutor-knowledge__title">
                  <span class="tutor-knowledge__line" />
                  经典机械结构知识库
                  <span class="tutor-knowledge__line" />
                </p>
                <div class="tutor-knowledge__grid">
                  <div
                    v-for="cat in mechCategories"
                    :key="cat.key"
                    class="tutor-knowledge__card"
                  >
                    <p class="tutor-knowledge__cat">
                      <span
                        class="inline-block h-2 w-2 rounded-full"
                        :style="{ background: cat.color, boxShadow: `0 0 8px ${cat.color}` }"
                        aria-hidden="true"
                      />
                      {{ cat.label }}
                    </p>
                    <p class="tutor-knowledge__hint">{{ cat.hint }}</p>
                    <div class="flex flex-wrap gap-1.5">
                      <button
                        v-for="item in mechByCategory(cat.key)"
                        :key="item.id"
                        type="button"
                        class="tutor-mech"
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

          <!-- 输入区：一体化圆角框 -->
          <div class="tutor-composer">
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

            <p class="tutor-hint">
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

            <div class="tutor-composer__box">
              <el-input
                ref="inputRef"
                v-model="input"
                type="textarea"
                :rows="3"
                resize="none"
                :readonly="voiceListening || voiceTranscribing"
                placeholder="例如：潮湿车间里，干黏附足还能否做主承载？"
                class="tutor-textarea"
                @keydown.enter.exact.prevent="send()"
              />
              <div class="tutor-composer__bar">
                <div class="tutor-composer__tools">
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
                <el-button
                  type="primary"
                  class="btn-accent tutor-send"
                  :loading="sending || streaming || waiting"
                  :icon="Promotion"
                  @click="send()"
                >
                  发送
                </el-button>
              </div>
            </div>
          </div>
        </section>
      </div>
    </StateView>
  </div>
</template>
<style scoped>
.tutor-shell { color: var(--bio-paper); }
.tutor-head {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 3.4rem;
  padding: 0.25rem 0.25rem;
}
.tutor-head__main {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.3rem;
  min-width: 0;
  text-align: center;
}
.tutor-head__title-row {
  display: inline-flex;
  align-items: center;
  gap: 0.55rem;
}
.tutor-head__badge {
  flex: none;
  display: grid;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  border-radius: 0.75rem;
  color: #fff;
  background: linear-gradient(135deg, #1d4ed8 0%, #2f6bff 46%, #7cc4ff 100%);
  box-shadow:
    0 6px 16px rgba(47, 107, 255, 0.28),
    inset 0 0 0 1px rgba(255, 255, 255, 0.45);
}
.tutor-head__title { margin: 0; font-size: 1.25rem; font-weight: 700; letter-spacing: 0.03em; line-height: 1.3; }
.tutor-head__sub { margin: 0; font-size: 0.75rem; color: var(--bio-mist); }
.tutor-head__right {
  position: absolute;
  right: 0.25rem;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
@media (max-width: 720px) {
  .tutor-head { flex-direction: column; gap: 0.45rem; min-height: 0; }
  .tutor-head__right { position: static; transform: none; }
}

.tutor-board {
  display: grid;
  grid-template-columns: 248px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--bio-line);
  border-radius: 1rem;
  background: var(--bio-panel);
  box-shadow: var(--bio-shadow);
}
.tutor-side {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 0.85rem;
  border-right: 1px solid var(--bio-line);
  background: color-mix(in srgb, var(--bio-teal) 4%, var(--bio-panel));
}
.tutor-side__actions { display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.75rem; }
.tutor-new-btn { flex: 1; }
.tutor-side__label { margin: 0 0.2rem 0.4rem; font-size: 0.7rem; letter-spacing: 0.08em; color: var(--bio-mist); }
.tutor-side__list { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 0.25rem; }
.tutor-conv {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  width: 100%;
  padding: 0.5rem 0.6rem;
  border: 0;
  border-left: 3px solid transparent;
  border-radius: 0.55rem;
  background: transparent;
  color: var(--bio-paper);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.tutor-conv:hover { background: color-mix(in srgb, var(--bio-teal) 7%, transparent); }
.tutor-conv.active {
  background: color-mix(in srgb, var(--bio-teal) 12%, transparent);
  border-left-color: var(--bio-teal);
}
.tutor-conv__title { font-size: 0.85rem; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tutor-conv__time { font-size: 0.7rem; color: var(--bio-mist); }
.tutor-side__empty { padding: 0.75rem 0.4rem; font-size: 0.78rem; line-height: 1.6; color: var(--bio-mist); }

.tutor-chat { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.tutor-messages { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 0.85rem; padding: 1rem 1.1rem; }
.tutor-row { display: flex; align-items: flex-start; gap: 0.55rem; }
.tutor-row.is-user { justify-content: flex-end; }
.tutor-avatar {
  flex: none;
  display: grid;
  place-items: center;
  width: 2rem;
  height: 2rem;
  border-radius: 0.7rem;
  overflow: hidden;
  background: color-mix(in srgb, var(--bio-teal) 10%, var(--bio-panel));
}
.tutor-avatar img { width: 100%; height: 100%; object-fit: contain; display: block; }
.tutor-bubble {
  max-width: min(78%, 720px);
  padding: 0.65rem 0.9rem;
  border-radius: 1rem;
  font-size: 0.875rem;
  line-height: 1.75;
  overflow-wrap: anywhere;
}
.tutor-bubble--ai {
  border-top-left-radius: 0.35rem;
  background: color-mix(in srgb, var(--bio-ink) 55%, var(--bio-panel));
  color: var(--bio-paper);
}
.tutor-bubble--user {
  border-top-right-radius: 0.35rem;
  background: rgba(186, 220, 255, 0.95);
  color: #12304a;
  box-shadow: inset 0 0 0 1px rgba(90, 160, 220, 0.25);
}
:global(html.dark) .tutor-bubble--user {
  background: rgba(96, 165, 250, 0.24);
  color: #e8f3ff;
  box-shadow: inset 0 0 0 1px rgba(147, 197, 253, 0.26);
}

/* 助教回复 Markdown 排版（v-html 子元素需经 :deep 命中，且不能用 pre-wrap 否则标签换行会多出空行） */
.tutor-md { white-space: normal; min-width: 0; }
.tutor-md :deep(p) { margin: 0.4rem 0; }
.tutor-md :deep(> :first-child) { margin-top: 0; }
.tutor-md :deep(> :last-child) { margin-bottom: 0; }
.tutor-md :deep(h2),
.tutor-md :deep(h3),
.tutor-md :deep(h4),
.tutor-md :deep(h5) {
  margin: 0.65rem 0 0.35rem;
  font-weight: 700;
  line-height: 1.45;
  color: var(--bio-paper);
}
.tutor-md :deep(h2) { font-size: 1.18rem; }
.tutor-md :deep(h3) { font-size: 1.1rem; }
.tutor-md :deep(h4) { font-size: 1.02rem; }
.tutor-md :deep(h5) { font-size: 0.95rem; }
.tutor-md :deep(h2:first-child),
.tutor-md :deep(h3:first-child),
.tutor-md :deep(h4:first-child),
.tutor-md :deep(h5:first-child) { margin-top: 0; }
.tutor-md :deep(ul),
.tutor-md :deep(ol) {
  margin: 0.4rem 0;
  padding-left: 1.35rem;
}
.tutor-md :deep(li + li) { margin-top: 0.2rem; }
.tutor-md :deep(li > ul),
.tutor-md :deep(li > ol) { margin: 0.2rem 0; }
.tutor-md :deep(strong) { font-weight: 700; color: inherit; }
.tutor-md :deep(a) {
  color: var(--bio-teal);
  text-decoration: underline;
  text-underline-offset: 2px;
  word-break: break-all;
}
.tutor-md :deep(a:hover) { opacity: 0.85; }
.tutor-md :deep(code) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.86em;
  padding: 0.1em 0.36em;
  border-radius: 0.3rem;
  background: color-mix(in srgb, var(--bio-teal) 14%, transparent);
  color: inherit;
  white-space: normal;
}
.tutor-md :deep(pre) {
  margin: 0.5rem 0;
  padding: 0.65rem 0.8rem;
  border-radius: 0.55rem;
  background: color-mix(in srgb, var(--bio-ink) 82%, #000);
  border: 1px solid var(--bio-line);
  overflow-x: auto;
  line-height: 1.6;
}
.tutor-md :deep(pre code) {
  padding: 0;
  background: none;
  font-size: 0.82rem;
  white-space: pre;
}
.tutor-md :deep(blockquote) {
  margin: 0.45rem 0;
  padding: 0.2rem 0 0.2rem 0.75rem;
  border-left: 3px solid color-mix(in srgb, var(--bio-teal) 65%, transparent);
  background: color-mix(in srgb, var(--bio-teal) 6%, transparent);
  border-radius: 0 0.35rem 0.35rem 0;
  color: color-mix(in srgb, var(--bio-paper) 86%, transparent);
}
.tutor-md :deep(blockquote > :first-child) { margin-top: 0; }
.tutor-md :deep(blockquote > :last-child) { margin-bottom: 0; }
.tutor-md :deep(hr) {
  margin: 0.6rem 0;
  border: 0;
  border-top: 1px solid var(--bio-line);
}

.tutor-hello { max-width: 760px; margin: 0.25rem auto 0; width: 100%; }
.tutor-hello__head { display: flex; align-items: center; gap: 0.75rem; padding: 0.25rem 0.25rem 0.75rem; }
.tutor-hello__img { width: 3rem; height: 3rem; object-fit: contain; flex: none; }
.tutor-hello__title { margin: 0; font-size: 0.95rem; font-weight: 600; }
.tutor-hello__desc { margin: 0.15rem 0 0; font-size: 0.78rem; line-height: 1.6; color: var(--bio-mist); }
.tutor-hello__guest {
  margin: 0 0 0.5rem;
  padding: 0.5rem 0.75rem;
  border: 1px solid color-mix(in srgb, var(--bio-teal) 28%, transparent);
  border-radius: 0.6rem;
  background: color-mix(in srgb, var(--bio-teal) 8%, transparent);
  font-size: 0.75rem;
  line-height: 1.6;
  color: var(--bio-teal);
}
.tutor-hello__grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.5rem; }
.tutor-suggest {
  padding: 0.55rem 0.75rem;
  border: 1px solid var(--bio-line);
  border-radius: 0.7rem;
  background: color-mix(in srgb, var(--bio-ink) 35%, transparent);
  color: var(--bio-paper);
  font-size: 0.8rem;
  line-height: 1.5;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, transform 0.15s ease;
}
.tutor-suggest:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--bio-teal) 50%, transparent);
  background: color-mix(in srgb, var(--bio-teal) 7%, transparent);
  transform: translateY(-1px);
}
.tutor-suggest:disabled { opacity: 0.55; cursor: not-allowed; }
.tutor-knowledge { margin-top: 1.1rem; }
.tutor-knowledge__title {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  margin: 0 0 0.55rem;
  font-size: 0.74rem;
  font-weight: 500;
  letter-spacing: 0.04em;
  color: var(--bio-mist);
}
.tutor-knowledge__line { flex: 1; height: 1px; background: var(--bio-line); }
.tutor-knowledge__grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.6rem; }
.tutor-knowledge__card {
  padding: 0.65rem 0.75rem;
  border: 1px solid var(--bio-line);
  border-radius: 0.75rem;
  background: color-mix(in srgb, var(--bio-ink) 35%, transparent);
}
.tutor-knowledge__cat { display: flex; align-items: center; gap: 0.4rem; margin: 0 0 0.3rem; font-size: 0.82rem; font-weight: 600; }
.tutor-knowledge__hint { margin: 0 0 0.45rem; font-size: 0.72rem; line-height: 1.55; color: var(--bio-mist); }
.tutor-mech {
  padding: 0.15rem 0.6rem;
  border: 1px solid var(--bio-line);
  border-radius: 999px;
  background: transparent;
  color: color-mix(in srgb, var(--bio-paper) 82%, transparent);
  font-size: 0.72rem;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease;
}
.tutor-mech:hover:not(:disabled) { border-color: color-mix(in srgb, var(--bio-teal) 55%, transparent); color: var(--bio-teal); }

.tutor-composer {
  flex: none;
  padding: 0.6rem 0.9rem 0.85rem;
  border-top: 1px solid var(--bio-line);
  background: color-mix(in srgb, var(--bio-panel) 96%, transparent);
}
.tutor-hint {
  margin: 0 0 0.4rem;
  font-size: 0.72rem;
  color: var(--bio-mist);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tutor-composer__box {
  padding: 0.3rem 0.45rem 0.45rem;
  border: 1px solid var(--bio-line);
  border-radius: 0.9rem;
  background: var(--bio-panel);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.tutor-composer__box:focus-within {
  border-color: color-mix(in srgb, var(--bio-teal) 55%, transparent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--bio-teal) 12%, transparent);
}
.tutor-textarea :deep(.el-textarea__inner) {
  border: 0;
  box-shadow: none !important;
  background: transparent;
  padding: 0.35rem 0.4rem;
  font-size: 0.875rem;
  line-height: 1.7;
  color: var(--bio-paper);
  resize: none;
}
.tutor-composer__bar { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin-top: 0.25rem; }
.tutor-composer__tools { display: flex; align-items: center; gap: 0.4rem; min-width: 0; }
.tutor-send { padding-left: 1.1rem; padding-right: 1.1rem; }

@media (max-width: 960px) {
  .tutor-board { grid-template-columns: 1fr; grid-template-rows: auto minmax(0, 1fr); }
  .tutor-side { border-right: 0; border-bottom: 1px solid var(--bio-line); }
  .tutor-side__label { display: none; }
  .tutor-side__list { flex-direction: row; overflow-x: auto; overflow-y: hidden; }
  .tutor-conv { width: auto; min-width: 9.5rem; flex: none; border-left: 0; border-bottom: 2px solid transparent; }
  .tutor-conv.active { border-bottom-color: var(--bio-teal); }
  .tutor-side__empty { padding: 0.35rem; white-space: nowrap; }
  .tutor-hello__grid, .tutor-knowledge__grid { grid-template-columns: 1fr; }
}
</style>
