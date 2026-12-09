import { onScopeDispose, ref } from 'vue'
import { ElMessage } from 'element-plus'

const TARGET_RATE = 16000
const MIN_SECONDS = 0.6
const MAX_SECONDS = 28

const SERVER_ERRORS = {
  not_configured: '未启用语音识别：缺少本地模型或百度 Key',
  model_missing: '本地语音模型缺失：请确认 models/paraformer-zh-small 存在',
  audio_too_short: '录音太短，请说完整一句话',
  timeout: '语音识别超时，请重试',
  baidu_auth: '百度语音鉴权失败，请检查 API Key / Secret Key',
  baidu_3301: '未识别到有效语音，请靠近麦克风重说',
  baidu_3302: '百度语音鉴权失败，请检查 API Key / Secret Key',
  baidu_3303: '语音服务端异常，请稍后重试',
  baidu_3304: '语音请求超限，请稍后重试',
  baidu_3305: '语音服务被禁用，请检查账号状态',
  baidu_3307: '录音过长，请控制在 30 秒内',
  baidu_3308: '录音为空，请重新录制',
  baidu_3309: '音频数据格式错误',
  baidu_3310: '音频格式不支持',
  baidu_3311: '音频文件过大',
  baidu_3312: '音频采样率错误',
  baidu_3313: '百度语音账号被冻结',
  baidu_3314: '录音太短，请说完整一句话',
}

/** 把任意采样率单声道浮点数组重采样到 16k */
const downsample = (input, inRate, outRate = TARGET_RATE) => {
  if (inRate === outRate) return input
  const ratio = inRate / outRate
  const length = Math.max(1, Math.floor(input.length / ratio))
  const output = new Float32Array(length)
  for (let i = 0; i < length; i += 1) {
    const start = Math.floor(i * ratio)
    const end = Math.min(input.length, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = start; j < end; j += 1) sum += input[j]
    output[i] = sum / Math.max(1, end - start)
  }
  return output
}

const toPcm16 = (floats) => {
  const pcm = new Int16Array(floats.length)
  for (let i = 0; i < floats.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, floats[i]))
    pcm[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff
  }
  return pcm
}

const concatChunks = (chunks) => {
  const total = chunks.reduce((sum, item) => sum + item.length, 0)
  const merged = new Float32Array(total)
  let offset = 0
  chunks.forEach((item) => {
    merged.set(item, offset)
    offset += item.length
  })
  return merged
}

/**
 * 服务端语音识别：浏览器采集 16k PCM，经本机代理转发。
 * provider 由 /llm/asr/status 决定：baidu（需 Key）或 sherpa（本地模型，零 Key）。
 */
export const useServerSpeechInput = (options = {}) => {
  const { onUpdate, onComplete } = options
  const ready = ref(false)
  const checking = ref(true)
  const listening = ref(false)
  const transcribing = ref(false)
  const seconds = ref(0)
  /** 'baidu' | 'sherpa' | '' */
  const provider = ref('')

  /** @type {MediaStream | null} */
  let stream = null
  /** @type {AudioContext | null} */
  let audioContext = null
  let sourceNode = null
  let processor = null
  let muteNode = null
  /** @type {Float32Array[]} */
  let chunks = []
  let recordRate = TARGET_RATE
  let startedAt = 0
  let timer = 0
  let cancelled = false
  /** @type {AbortController | null} */
  let uploadController = null

  /** 探测本机代理可用的识别引擎 */
  const check = async () => {
    checking.value = true
    try {
      const response = await fetch('/llm/asr/status')
      const data = await response.json().catch(() => ({}))
      provider.value = data.provider || (data.baidu ? 'baidu' : data.sherpa ? 'sherpa' : '')
      ready.value = Boolean(provider.value)
    } catch {
      provider.value = ''
      ready.value = false
    } finally {
      checking.value = false
    }
    return ready.value
  }

  const cleanup = () => {
    window.clearInterval(timer)
    timer = 0
    if (processor) {
      processor.onaudioprocess = null
      processor.disconnect()
      processor = null
    }
    if (sourceNode) {
      sourceNode.disconnect()
      sourceNode = null
    }
    if (muteNode) {
      muteNode.disconnect()
      muteNode = null
    }
    if (audioContext) {
      audioContext.close().catch(() => {})
      audioContext = null
    }
    if (stream) {
      stream.getTracks().forEach((track) => track.stop())
      stream = null
    }
  }

  const postAudio = async (pcm) => {
    uploadController = new AbortController()
    const response = await fetch(`/llm/asr/${provider.value}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: pcm,
      signal: uploadController.signal,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      const code = data?.error?.code || ''
      const error = new Error(code || 'asr_failed')
      error.userMessage =
        SERVER_ERRORS[code] || data?.error?.message || '语音识别失败，请重试'
      throw error
    }
    return String(data.text || '').trim()
  }

  const stop = async () => {
    if (!listening.value) return
    const duration = (Date.now() - startedAt) / 1000
    listening.value = false
    window.clearInterval(timer)
    timer = 0
    const recorded = concatChunks(chunks)
    chunks = []
    cleanup()

    if (cancelled) return
    if (duration < MIN_SECONDS || !recorded.length) {
      ElMessage.warning('录音太短，请说完整一句话')
      return
    }

    transcribing.value = true
    try {
      const pcm = toPcm16(downsample(recorded, recordRate))
      const text = await postAudio(pcm)
      if (cancelled) return
      if (text) {
        if (typeof onUpdate === 'function') onUpdate(text)
        if (typeof onComplete === 'function') onComplete(text)
      } else {
        ElMessage.warning('没有识别到内容，请再说一次')
      }
    } catch (error) {
      if (cancelled) return
      ElMessage.warning(error.userMessage || '语音识别失败，请重试')
    } finally {
      uploadController = null
      transcribing.value = false
      seconds.value = 0
    }
  }

  const abort = () => {
    cancelled = true
    uploadController?.abort()
    uploadController = null
    listening.value = false
    transcribing.value = false
    seconds.value = 0
    chunks = []
    cleanup()
  }

  const start = async () => {
    if (listening.value || transcribing.value) return false
    if (!ready.value) {
      ElMessage.warning('未启用语音识别：缺少本地模型或百度 Key')
      return false
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      ElMessage.warning('当前浏览器不支持录音，请使用 Chrome / Edge')
      return false
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
    } catch (error) {
      ElMessage.warning(
        error?.name === 'NotAllowedError'
          ? '麦克风权限被拒绝，请在浏览器地址栏允许麦克风后重试'
          : '没有检测到可用的麦克风',
      )
      return false
    }

    try {
      audioContext = new AudioContext({ sampleRate: TARGET_RATE })
    } catch {
      audioContext = new AudioContext()
    }
    await audioContext.resume().catch(() => {})
    recordRate = audioContext.sampleRate

    sourceNode = audioContext.createMediaStreamSource(stream)
    processor = audioContext.createScriptProcessor(4096, 1, 1)
    muteNode = audioContext.createGain()
    muteNode.gain.value = 0
    chunks = []
    cancelled = false
    processor.onaudioprocess = (event) => {
      chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)))
    }
    sourceNode.connect(processor)
    processor.connect(muteNode)
    muteNode.connect(audioContext.destination)

    listening.value = true
    startedAt = Date.now()
    seconds.value = 0
    timer = window.setInterval(() => {
      seconds.value = (Date.now() - startedAt) / 1000
      if (seconds.value >= MAX_SECONDS) {
        ElMessage.info(`已达到 ${MAX_SECONDS} 秒上限，自动结束录音`)
        stop()
      }
    }, 200)
    return true
  }

  onScopeDispose(abort)

  return {
    ready,
    checking,
    listening,
    transcribing,
    seconds,
    provider,
    check,
    start,
    stop,
    abort,
  }
}
