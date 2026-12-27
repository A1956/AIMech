/**
 * AI 助教前置安全预检（前端调用层）。
 * 文本 / 语音转写结果 / 图片在进入助教业务逻辑、扣除额度或调用大模型前，先请求服务端安全审查模型。
 * - 200：{ action: 'allow' | 'sanitize' | 'block' | 'off_topic', text, ticket, message }
 * - 失败 / 超时 / 非法响应：一律按拒绝处理（fail-closed）
 * - 503 ai_not_configured / 401：服务端未启用云端模型或未登录，沿用原有本地引擎 / 鉴权提示流程
 */
const UNAVAILABLE_MESSAGE = '安全预检暂时不可用（超时或异常），本次提问已拒绝，请稍后重试。'
const PRECHECK_TIMEOUT_MS = 15000

export const SAFETY_UNAVAILABLE_MESSAGE = UNAVAILABLE_MESSAGE

/**
 * @param {{ text?: string, images?: string[] }} input
 * @returns {Promise<{ allowed: boolean, action: 'allow'|'sanitize'|'block'|'off_topic', text: string, ticket: string, message: string, category: string, masked: boolean, skipped?: boolean }>}
 */
export const precheckTutorInput = async ({ text = '', images = [] } = {}) => {
  const kind = images.length ? 'vision' : 'chat'
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), PRECHECK_TIMEOUT_MS)
  const deny = (message, category = 'precheck_failed', action = 'block') => ({
    allowed: false,
    action,
    text: '',
    ticket: '',
    message: message || UNAVAILABLE_MESSAGE,
    category,
    masked: false,
  })
  try {
    const response = await fetch('/api/ai/precheck', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, images, kind }),
    })
    let data = null
    try {
      data = await response.json()
    } catch {
      data = null
    }
    if (response.status === 200 && data && typeof data.action === 'string') {
      if (data.action === 'block' || data.action === 'off_topic') {
        return deny(data.message, data.category || data.action, data.action)
      }
      return {
        allowed: true,
        action: data.action === 'sanitize' ? 'sanitize' : 'allow',
        text: typeof data.text === 'string' ? data.text : text,
        ticket: typeof data.ticket === 'string' ? data.ticket : '',
        message: '',
        category: data.category || 'none',
        masked: Boolean(data.masked),
      }
    }
    if (response.status === 503) {
      // 未配置云端模型：没有大模型可调，沿用原有本地引擎流程
      if (data?.code === 'ai_not_configured') {
        return { allowed: true, action: 'allow', text, ticket: '', message: '', category: 'none', masked: false, skipped: true }
      }
      return deny(data?.message || UNAVAILABLE_MESSAGE, 'precheck_failed')
    }
    if (response.status === 401 || response.status === 403) {
      // 未登录 / 游客会话：沿用原有流程（云端代理仍会拒绝匿名调用）
      return { allowed: true, action: 'allow', text, ticket: '', message: '', category: 'none', masked: false, skipped: true }
    }
    if (response.status === 429) {
      return deny(data?.message || '请求过于频繁，请稍后再试', 'rate_limited')
    }
    return deny(data?.message || UNAVAILABLE_MESSAGE, 'precheck_failed')
  } catch {
    return deny(UNAVAILABLE_MESSAGE, 'precheck_failed')
  } finally {
    window.clearTimeout(timer)
  }
}
