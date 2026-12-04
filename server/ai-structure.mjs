/**
 * 阶段五结构化输出：/llm/ai/structure
 * 使用 Vercel AI SDK v5 的 generateObject + Zod Schema，把设计评审建议约束成
 * 受控 JSON（type/title/text/caseId）。前端只用白名单组件渲染，禁止 v-html。
 * 开关在前端：VITE_AI_STRUCTURE_ENABLED=true 时 DesignView 才请求本路由。
 */
import { generateObject } from 'ai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { z } from 'zod'

const sendJson = (res, status, payload) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(payload))
}

const STRUCTURE_TIMEOUT_MS = 20000
const MAX_SCHEMES = 5

export const designAdviceSchema = z.object({
  summary: z.string().min(1).max(280),
  items: z
    .array(
      z.object({
        type: z.enum(['insight', 'caution', 'parameter', 'case']),
        title: z.string().min(1).max(40),
        text: z.string().min(1).max(240),
        caseId: z.number().int().min(1).max(999).optional(),
      }),
    )
    .min(1)
    .max(6),
})

const inRange = (value, min, max) => {
  const num = Number(value)
  return Number.isFinite(num) && num >= min && num <= max
}

const isShortText = (value, max) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max

/** 请求体白名单校验：约束数值范围 + 方案条数与字段长度，全部在服务端判定 */
export const isValidDesignRequest = (body) => {
  const constraints = body?.constraints
  if (!constraints || typeof constraints !== 'object') return false
  if (
    !inRange(constraints.load, 1, 5000) ||
    !inRange(constraints.stroke, 1, 5000) ||
    !inRange(constraints.weightLimit, 0.1, 200)
  ) {
    return false
  }
  if (!isShortText(constraints.environment, 20) || !isShortText(constraints.precision, 20)) {
    return false
  }

  const schemes = body?.schemes
  if (!Array.isArray(schemes) || !schemes.length || schemes.length > MAX_SCHEMES) return false
  return schemes.every(
    (item) =>
      item &&
      Number.isInteger(item.caseId) &&
      item.caseId > 0 &&
      isShortText(item.title, 60) &&
      isShortText(item.focus, 60) &&
      Number.isFinite(Number(item.score)),
  )
}

const buildSystemPrompt = () =>
  '你是仿生机械设计评审助手。只依据用户给出的约束与候选方案给出结构化建议，不要编造未提供的参数、材料或案例。' +
  '一律用中文回答。type 只能是 insight（机理洞察）、caution（风险）、parameter（参数关注点）、case（案例关联）四种；' +
  'title 不超过 40 字，text 不超过 240 字；caseId 只能取自输入方案中的值，没有对应案例时省略。'

const buildPrompt = (body) =>
  JSON.stringify(
    {
      约束: {
        载荷N: body.constraints.load,
        行程mm: body.constraints.stroke,
        重量上限kg: body.constraints.weightLimit,
        环境: body.constraints.environment,
        精度: body.constraints.precision,
      },
      候选方案: body.schemes.map((item) => ({
        caseId: item.caseId,
        title: item.title,
        focus: item.focus,
        score: item.score,
      })),
    },
    null,
    2,
  )

/**
 * 处理 /llm/ai/structure：结构化设计建议。
 * @param {NodeJS.ProcessEnv} config 服务端环境变量
 * @param {Record<string, unknown>} body 已解析的请求体
 * @param {import('node:http').ServerResponse} res
 */
export const handleAiStructure = async (config, body, res) => {
  const apiKey = config.DEEPSEEK_API_KEY?.trim()
  if (!apiKey) {
    sendJson(res, 503, {
      error: { code: 'not_configured', message: 'Structured output is not configured' },
    })
    return
  }
  if (!isValidDesignRequest(body)) {
    sendJson(res, 400, { error: { message: 'Invalid design request' } })
    return
  }

  const provider = createOpenAICompatible({
    baseURL: config.DEEPSEEK_BASE_URL?.trim() || 'https://api.deepseek.com',
    apiKey,
    name: 'deepseek-compatible',
  })

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), STRUCTURE_TIMEOUT_MS)
  res.once('close', () => {
    if (!res.writableEnded) controller.abort()
  })

  try {
    const { object } = await generateObject({
      model: provider(config.DEEPSEEK_MODEL?.trim() || 'deepseek-chat'),
      schema: designAdviceSchema,
      system: buildSystemPrompt(),
      prompt: buildPrompt(body),
      temperature: 0.2,
      abortSignal: controller.signal,
    })
    sendJson(res, 200, { object })
  } catch (error) {
    if (error?.name === 'AbortError') {
      sendJson(res, 504, { error: { code: 'structure_timeout', message: 'Structured output timed out' } })
      return
    }
    console.warn('[ai-structure] failed:', error?.message || error)
    sendJson(res, 502, { error: { code: 'structure_failed', message: 'Structured output failed' } })
  } finally {
    clearTimeout(timer)
  }
}
