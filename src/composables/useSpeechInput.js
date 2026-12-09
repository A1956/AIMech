import { onScopeDispose, ref } from 'vue'
import { ElMessage } from 'element-plus'

/** Web Speech API：SpeechRecognition / webkitSpeechRecognition */
const getRecognitionCtor = () => {
  if (typeof window === 'undefined') return null
  return window.SpeechRecognition || window.webkitSpeechRecognition || null
}

export const speechInputSupported = () => Boolean(getRecognitionCtor())

const ERROR_HINTS = {
  'not-allowed': '麦克风权限被拒绝，请在浏览器地址栏允许麦克风后重试',
  'service-not-allowed': '浏览器禁用了语音识别服务，请检查浏览器设置',
  'audio-capture': '没有检测到可用的麦克风',
  'network': '语音识别服务网络异常（Chrome 依赖境外服务），建议改用 Edge 或配置百度语音识别',
  'no-speech': '没有听到声音，请靠近麦克风再说一次',
  'language-not-supported': '当前环境不支持中文语音识别',
}

/**
 * 语音输入：识别结果通过 onUpdate 回传（final + interim 拼接文本）
 * @param {{
 *   lang?: string,
 *   onUpdate?: (text: string) => void,
 *   onComplete?: (text: string) => void,
 * }} [options] onComplete 在一次识别结束时回调（仅含最终文本）
 */
export const useSpeechInput = (options = {}) => {
  const { lang = 'zh-CN', onUpdate, onComplete } = options
  const supported = ref(speechInputSupported())
  const listening = ref(false)
  const finalText = ref('')
  const interimText = ref('')
  /** @type {any} */
  let recognition = null
  /** 中止后丢弃迟到结果，不回写输入框 */
  let discarded = false

  const emit = () => {
    if (typeof onUpdate === 'function') onUpdate(`${finalText.value}${interimText.value}`)
  }

  const handleResult = (event) => {
    let finals = ''
    let interim = ''
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i]
      const text = result[0]?.transcript || ''
      if (result.isFinal) finals += text
      else interim += text
    }
    if (finals) finalText.value += finals
    interimText.value = interim
    emit()
  }

  const handleError = (event) => {
    const code = event?.error || ''
    if (code === 'aborted') return
    const hint = ERROR_HINTS[code] || '语音识别失败，请重试或改用键盘输入'
    ElMessage.warning(hint)
  }

  const stop = () => {
    if (!listening.value) return
    listening.value = false
    discarded = false
    try {
      // stop() 会更早触发最后一次 final 结果，再由 onend 收尾
      recognition.stop()
    } catch {
      /* 已停止 */
    }
  }

  const abort = () => {
    discarded = true
    interimText.value = ''
    try {
      recognition?.abort()
    } catch {
      /* ignore */
    }
    listening.value = false
  }

  /**
   * 开始识别；不支持时给出提示并返回 false
   * @returns {boolean}
   */
  const start = () => {
    if (listening.value) return true
    const Ctor = getRecognitionCtor()
    if (!Ctor) {
      ElMessage.warning('当前浏览器不支持语音输入，请使用 Chrome / Edge')
      return false
    }
    try {
      recognition?.abort()
    } catch {
      /* ignore */
    }
    discarded = false
    finalText.value = ''
    interimText.value = ''

    recognition = new Ctor()
    recognition.lang = lang
    recognition.continuous = true
    recognition.interimResults = true
    recognition.maxAlternatives = 1
    recognition.onresult = handleResult
    recognition.onerror = handleError
    recognition.onend = () => {
      listening.value = false
      interimText.value = ''
      if (discarded) return
      emit()
      const text = finalText.value.trim()
      if (text && typeof onComplete === 'function') onComplete(text)
    }

    try {
      recognition.start()
      listening.value = true
      return true
    } catch {
      listening.value = false
      recognition = null
      ElMessage.warning('语音识别启动失败，请稍后重试')
      return false
    }
  }

  const toggle = () => {
    if (listening.value) stop()
    else start()
  }

  onScopeDispose(abort)

  return {
    supported,
    listening,
    finalText,
    interimText,
    start,
    stop,
    abort,
    toggle,
  }
}
