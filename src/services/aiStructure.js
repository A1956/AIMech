/**
 * 阶段五结构化输出传输层：走服务端 /llm/ai/structure（generateObject + Zod）。
 * 开关默认关闭，只有显式配置 VITE_AI_STRUCTURE_ENABLED=true 才请求；
 * 返回数据在客户端再做一次白名单裁剪，未知 type 降级为纯文本条目。
 */

const STRUCTURE_ENDPOINT = '/llm/ai/structure'
const ALLOWED_TYPES = new Set(['insight', 'caution', 'parameter', 'case'])
const REQUEST_TIMEOUT_MS = 20000

export const designAdviceEnabled = () =>
  String(import.meta.env.VITE_AI_STRUCTURE_ENABLED || '')
    .trim()
    .toLowerCase() === 'true'

const trimText = (value, max) =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

/** 白名单裁剪：type 只认四类，caseId 必须命中本次候选方案，其余字段截断 */
const sanitizeAdvice = (payload, allowedCaseIds) => {
  const summary = trimText(payload?.summary, 280)
  const items = Array.isArray(payload?.items)
    ? payload.items
        .slice(0, 6)
        .map((item) => {
          const text = trimText(item?.text, 240)
          if (!text) return null
          const title = trimText(item?.title, 40) || text.slice(0, 12)
          const type = ALLOWED_TYPES.has(item?.type) ? item.type : 'insight'
          const caseId =
            Number.isInteger(item?.caseId) && allowedCaseIds.has(item.caseId)
              ? item.caseId
              : undefined
          return caseId ? { type, title, text, caseId } : { type, title, text }
        })
        .filter(Boolean)
    : []
  if (!summary || !items.length) return null
  return { summary, items }
}

/**
 * 请求结构化设计建议。
 * @param {{
 *   constraints: { load: number, stroke: number, weightLimit: number, environment: string, precision: string },
 *   schemes: Array<{ caseId: number, title: string, focus: string, score: number }>,
 * }} payload
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ ok: boolean, data: null | { summary: string, items: Array }, error: string }>}
 */
export const requestDesignAdvice = async ({ constraints, schemes }, { signal } = {}) => {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  const onExternalAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  try {
    const response = await fetch(STRUCTURE_ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ constraints, schemes }),
    })

    if (response.status === 503) return { ok: false, data: null, error: 'not_configured' }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, data: null, error: 'auth' }
    }
    if (response.status === 402 || response.status === 429) {
      return { ok: false, data: null, error: 'limit' }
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
      return { ok: false, data: null, error: detail }
    }

    const payload = await response.json().catch(() => null)
    const data = sanitizeAdvice(
      payload?.object,
      new Set(schemes.map((item) => item.caseId)),
    )
    if (!data) return { ok: false, data: null, error: 'empty' }
    return { ok: true, data, error: '' }
  } catch (err) {
    if (err?.name === 'AbortError') {
      return { ok: false, data: null, error: signal?.aborted ? 'aborted' : 'timeout' }
    }
    return { ok: false, data: null, error: 'network' }
  } finally {
    window.clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onExternalAbort)
  }
}
