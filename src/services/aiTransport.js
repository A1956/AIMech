/**
 * 阶段四 AI SDK 试点传输层：走服务端 /llm/ai/chat（UI Message Stream）。
 * 设计依据：docs/技术方案-交互动效与3D可视化.md §4.2 —— 只使用 ai 核心（服务端），
 * 前端不加 @ai-sdk/vue（Vue hooks 成熟度低，客户端增量为 0），自行用 fetch 解析
 * UI Message Stream（SSE 行，data: {"type":"text-delta","delta":"..."}）。
 * 返回结构与 tutorEngine.requestChatStream 完全一致，由 createTutorReply 统一降级。
 */

const AI_CHAT_ENDPOINT = '/llm/ai/chat'

/** 灰度开关：仅当显式配置 VITE_AI_SDK_ENABLED=true 时启用 AI SDK 试点，默认走旧链路 */
export const aiSdkEnabled = () =>
  String(import.meta.env.VITE_AI_SDK_ENABLED || '').trim().toLowerCase() === 'true'

/** 流式超时：与 tutorEngine 读同一个 VITE_DEEPSEEK_TIMEOUT（内联读取避免循环依赖） */
const streamTimeoutMs = () => {
  const timeout = Number(import.meta.env.VITE_DEEPSEEK_TIMEOUT || 30000)
  return Number.isFinite(timeout) && timeout > 0 ? timeout : 30000
}

/**
 * 解析 UI Message Stream（SSE）。增量帧 `data: {"type":"text-delta","delta":"..."}`
 * 取 delta 累加；`{"type":"error","errorText":"..."}` 记录后按错误返回。
 * @returns {Promise<string>} 流内错误文本（无错误为空串）
 */
const consumeUiMessageStream = async (response, onDelta) => {
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let streamError = ''
  let done = false
  while (!done) {
    const chunk = await reader.read()
    done = chunk.done
    if (done) break
    buffer += decoder.decode(chunk.value, { stream: true })
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line.startsWith('data:')) {
        const raw = line.slice(5).trim()
        if (raw && raw !== '[DONE]') {
          try {
            const event = JSON.parse(raw)
            if (event?.type === 'text-delta' && typeof event.delta === 'string' && event.delta) {
              onDelta(event.delta)
            } else if (event?.type === 'error') {
              streamError = String(event.errorText || 'stream_error')
            }
          } catch {
            /* 忽略半帧或心跳 */
          }
        }
      }
      index = buffer.indexOf('\n')
    }
  }
  return streamError
}

/**
 * 调用服务端 AI SDK 聊天接口（流式），返回结构与 askDeepseek 一致。
 * 注意：messages 不含 system（提示词由服务端注入，见 tutorEngine.askDeepseek）。
 * @param {{
 *   messages: Array<{role: string, content: string}>,
 *   signal?: AbortSignal,
 *   onDelta?: (piece: string) => void,
 * }} options
 * @returns {Promise<{ ok: boolean, content: string, error: string }>}
 */
export const streamTutorAnswer = async ({ messages, signal, onDelta }) => {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), streamTimeoutMs())
  const onExternalAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  try {
    const response = await fetch(AI_CHAT_ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages }),
    })

    if (response.status === 503) {
      return { ok: false, content: '', error: 'not_configured' }
    }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, content: '', error: 'auth' }
    }
    if (response.status === 402 || response.status === 429) {
      return { ok: false, content: '', error: 'limit' }
    }
    if (!response.ok) {
      let detail = `http_${response.status}`
      try {
        const text = await response.text()
        const payload = text ? JSON.parse(text) : null
        if (payload?.error?.message) detail = payload.error.message
      } catch {
        /* 保留状态码 */
      }
      return { ok: false, content: '', error: detail }
    }

    const contentType = response.headers.get('content-type') || ''
    if (!contentType.includes('text/event-stream')) {
      return { ok: false, content: '', error: 'empty' }
    }

    let content = ''
    const streamError = await consumeUiMessageStream(response, (piece) => {
      content += piece
      onDelta?.(piece)
    })
    if (!content.trim()) {
      return { ok: false, content: '', error: streamError || 'empty' }
    }
    return { ok: true, content, error: '' }
  } catch (err) {
    if (err?.name === 'AbortError') {
      return { ok: false, content: '', error: signal?.aborted ? 'aborted' : 'timeout' }
    }
    return { ok: false, content: '', error: 'network' }
  } finally {
    window.clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onExternalAbort)
  }
}
