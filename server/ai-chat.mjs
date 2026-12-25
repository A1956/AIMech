/**
 * 阶段四 AI SDK 试点：/llm/ai/chat
 * 使用 Vercel AI SDK v5（streamText + OpenAI 兼容 Provider）输出 UI Message Stream，
 * 并向模型暴露只读工具 searchCases（检索本地案例库）。密钥仍只在服务端持有。
 * 开关在前端：VITE_AI_SDK_ENABLED=true 时 tutorEngine 才会调用本路由。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { convertToModelMessages, stepCountIs, streamText, tool } from 'ai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { z } from 'zod'
import { MECH_KNOWLEDGE } from '../src/data/mechKnowledge.js'

const sendJson = (res, status, payload) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(payload))
}

const CASES_DB_PATH = path.resolve(process.cwd(), 'mock/db.json')
/** 工具执行上限：超时或读取失败都返回空结果，由模型转述“未检索到” */
const TOOL_TIMEOUT_MS = 8000
const DEFAULT_CASE_LIMIT = 3
const MAX_MESSAGES = 32
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|jpg|webp);base64,/
const MAX_PART_TEXT = 4000
const MAX_IMAGE_BYTES = 4 * 1024 * 1024

/**
 * 只读检索本地案例库。供 AI 模型经 searchCases 工具调用，也可单测直调。
 * keyword 按大小写不敏感匹配案例的标题、生物原型、机理、结构与标签；
 * 任何失败（文件缺失 / 解析失败 / 超时）都返回 []，由上层按“未检索到”处理。
 * @param {string} keyword 检索关键词（1..50 字符）
 * @param {number} [limit] 返回条数（1..5，默认 3）
 * @param {string} [dbPath] 案例库路径（默认 mock/db.json，测试可覆盖）
 * @returns {Promise<Array>}
 */
export const searchCases = async (keyword, limit = DEFAULT_CASE_LIMIT, dbPath = CASES_DB_PATH) => {
  const text = String(keyword ?? '').trim()
  if (!text || text.length > 50) return []
  const parsed = Number(limit)
  const safeLimit = Number.isFinite(parsed)
    ? Math.min(Math.max(Math.trunc(parsed), 1), 5)
    : DEFAULT_CASE_LIMIT

  let timer
  try {
    return await Promise.race([
      (async () => {
        const db = JSON.parse(readFileSync(dbPath, 'utf8'))
        const cases = Array.isArray(db.cases) ? db.cases : []
        const lower = text.toLowerCase()
        return cases
          .filter((item) => {
            const haystack = [
              item?.title,
              item?.bioPrototype,
              item?.principle,
              item?.structure,
              Array.isArray(item?.tags) ? item.tags.join(' ') : '',
            ]
              .filter((part) => typeof part === 'string' && part)
              .join(' ')
              .toLowerCase()
            return haystack.includes(lower)
          })
          .slice(0, safeLimit)
      })(),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('searchCases timeout')), TOOL_TIMEOUT_MS)
      }),
    ])
  } catch (error) {
    console.warn('[ai-chat] searchCases degraded:', error?.message || error)
    return []
  } finally {
    clearTimeout(timer)
  }
}

const searchCasesTool = tool({
  description:
    '在仿生机械案例库中按关键词检索案例。回答任何案例问题前先调用本工具；输入用户问题里的核心词（如“壁虎”“蜂窝”“减阻”），返回最相关案例的机理、结构与参数。',
  inputSchema: z.object({
    keyword: z.string().min(1).max(50).describe('检索关键词，如案例名、生物原型或机理关键词'),
    limit: z.number().int().min(1).max(5).default(3).describe('返回条数，默认 3'),
  }),
  execute: async ({ keyword, limit }) => {
    try {
      return await searchCases(keyword, limit)
    } catch (error) {
      console.warn('[ai-chat] searchCases tool failed:', error?.message || error)
      return []
    }
  },
})

/** 机械知识库检索：中国传统机械 + 西方经典机械结构（数据与前端同源） */
export const searchMechKnowledge = (keyword, limit = 3) => {
  const text = String(keyword ?? '').trim().toLowerCase()
  if (!text || text.length > 50) return []
  const parsed = Number(limit)
  const safeLimit = Number.isFinite(parsed)
    ? Math.min(Math.max(Math.trunc(parsed), 1), 5)
    : 3
  return MECH_KNOWLEDGE.map((item) => {
    const haystack = [
      item.name,
      item.title,
      item.prototype,
      item.principle,
      item.plainTalk,
      item.structure,
      Array.isArray(item.tags) ? item.tags.join(' ') : '',
      Array.isArray(item.keywords) ? item.keywords.join(' ') : '',
    ]
      .filter((part) => typeof part === 'string' && part)
      .join(' ')
      .toLowerCase()
    return { item, hit: haystack.includes(text) }
  })
    .filter((entry) => entry.hit)
    .slice(0, safeLimit)
    .map((entry) => ({
      name: entry.item.name,
      title: entry.item.title,
      era: entry.item.era,
      principle: entry.item.principle,
      plainTalk: entry.item.plainTalk,
      structure: entry.item.structure,
      applications: entry.item.applications,
    }))
}

const searchMechTool = tool({
  description:
    '在中西方经典机械结构知识库中按关键词检索。当用户问中国传统机械（榫卯、指南车、水运仪象台、弩机、龙骨水车等）或西方经典机构（四杆机构、凸轮、齿轮、曲柄滑块、擒纵机构等）时调用；返回专业机理、通俗解释与现代应用。',
  inputSchema: z.object({
    keyword: z.string().min(1).max(50).describe('机械结构名称或机理关键词，如“指南车”“四杆机构”“擒纵”'),
    limit: z.number().int().min(1).max(5).default(3).describe('返回条数，默认 3'),
  }),
  execute: async ({ keyword, limit }) => searchMechKnowledge(keyword, limit),
})

/**
 * 校验客户端消息（宽松 UI message 形态）：
 * - role 只允许 user / assistant，system 提示词由服务端注入，客户端说了不算；
 * - content 为字符串，或 parts 数组（text / file 图片 dataURL，复用视觉路由的白名单思路）。
 */
const isValidChatMessage = (message) => {
  if (!message || !['user', 'assistant'].includes(message.role)) return false
  const content = message.content
  if (typeof content === 'string') return true
  if (!Array.isArray(content) || !content.length || content.length > 6) return false
  return content.every((part) => {
    if (!part || typeof part !== 'object') return false
    if (part.type === 'text') return typeof part.text === 'string' && part.text.length <= MAX_PART_TEXT
    if (part.type === 'file') {
      const mediaType = typeof part.mediaType === 'string' ? part.mediaType : part.file?.mediaType
      const url = typeof part.url === 'string' ? part.url : part.file?.url
      return (
        typeof mediaType === 'string' &&
        /^image\//.test(mediaType) &&
        IMAGE_DATA_URL.test(url || '') &&
        url.length < MAX_IMAGE_BYTES
      )
    }
    return false
  })
}

/**
 * 归一化为 UIMessage：convertToModelMessages 会直接读取 message.parts（不做校验），
 * 因此字符串 content 必须先包成 text part，图片 part 统一成 {type:'file', mediaType, url}。
 */
const toUiMessages = (messages) =>
  messages.map((message, index) => ({
    id: `legacy-${index}`,
    role: message.role,
    parts:
      typeof message.content === 'string'
        ? [{ type: 'text', text: message.content }]
        : message.content.map((part) =>
            part.type === 'text'
              ? { type: 'text', text: part.text }
              : {
                  type: 'file',
                  mediaType: typeof part.mediaType === 'string' ? part.mediaType : part.file?.mediaType,
                  url: typeof part.url === 'string' ? part.url : part.file?.url,
                },
          ),
  }))

/** 是否按英语提问：有足够拉丁字母，且几乎没有汉字时才判为英语（与 tutorEngine 保持一致） */
const isEnglishQuestion = (text) => {
  const value = String(text || '').trim()
  const letters = (value.match(/[A-Za-z]/g) || []).length
  const han = (value.match(/[\u4e00-\u9fff]/g) || []).length
  return han === 0 && letters >= 3
}

/** 服务端注入的 system 提示词：人设 + 语言规则 + 案例目录（目录进上下文，全文靠工具检索） */
const buildSystemPrompt = (cases, inEnglish) => {
  const langRule = inEnglish
    ? 'Reply in English because the user asked in English.'
    : '用户未用英语提问时，一律用中文回答，不要夹杂英文句子或英文复述。'
  const catalog = cases
    .map((item) => `${item.id}. ${item.title}：${String(item.principle || '').slice(0, 80)}`)
    .join('\n')
  const mechCatalog = MECH_KNOWLEDGE.map(
    (item) => `· ${item.name}（${String(item.principle || '').slice(0, 48)}…）`,
  ).join('\n')
  return `你是机械与机器人专业的仿生设计 AI 助教，名字叫「小智」。回答案例相关问题前，先用 searchCases 工具检索案例库，再只用检索到的案例机理组织答案，不要编造参数。当用户问中国传统机械（榫卯、指南车、水运仪象台、弩机等）或西方经典机构（四杆机构、凸轮、齿轮、擒纵机构等）时，先用 searchMech 工具检索，回答时先讲专业机理，再用一句通俗易懂的话解释，最后点明现代应用。${langRule}\n案例库目录：\n${catalog}\n\n机械知识库目录：\n${mechCatalog}`
}

/**
 * 处理 /llm/ai/chat：AI SDK 流式对话（UI Message Stream）。
 * 由 llm-proxy 在 readJson 之后调用；此处只做校验与流式输出，错误统一走 sendJson
 * 或外层 catch（headersSent 已防双写）。
 * @param {NodeJS.ProcessEnv} config 服务端环境变量
 * @param {{messages: Array}} body 已解析的请求体
 * @param {import('node:http').ServerResponse} res
 */
export const handleAiChat = async (config, body, res) => {
  const apiKey = config.DEEPSEEK_API_KEY?.trim()
  if (!apiKey) {
    sendJson(res, 503, { error: { code: 'not_configured', message: 'AI chat is not configured' } })
    return
  }

  if (
    !Array.isArray(body?.messages) ||
    !body.messages.length ||
    body.messages.length > MAX_MESSAGES ||
    !body.messages.every(isValidChatMessage)
  ) {
    sendJson(res, 400, { error: { message: 'Invalid AI chat messages' } })
    return
  }

  // 案例库只在服务端读取：目录进 system，全文由模型经 searchCases 工具按需检索
  let cases = []
  try {
    const dbPath = config.AI_CASES_DB?.trim() || CASES_DB_PATH
    const db = JSON.parse(readFileSync(dbPath, 'utf8'))
    cases = Array.isArray(db.cases) ? db.cases : []
  } catch (error) {
    console.warn('[ai-chat] cases db unavailable:', error?.message || error)
  }

  const lastUser = [...body.messages].reverse().find((message) => message.role === 'user')
  const lastText =
    typeof lastUser?.content === 'string'
      ? lastUser.content
      : (Array.isArray(lastUser?.content) ? lastUser.content : [])
          .filter((part) => part?.type === 'text')
          .map((part) => part.text)
          .join(' ')

  const provider = createOpenAICompatible({
    baseURL: config.DEEPSEEK_BASE_URL?.trim() || 'https://api.deepseek.com',
    apiKey,
    name: 'deepseek-compatible',
  })

  const abortController = new AbortController()
  res.once('close', () => {
    if (!res.writableEnded) abortController.abort()
  })

  const result = streamText({
    model: provider(config.DEEPSEEK_MODEL?.trim() || 'deepseek-chat'),
    system: buildSystemPrompt(cases, isEnglishQuestion(lastText)),
    messages: convertToModelMessages(toUiMessages(body.messages)),
    tools: { searchCases: searchCasesTool, searchMech: searchMechTool },
    temperature: 0.3,
    // v5 默认 stepCountIs(1)：工具返回后立即停止。放开步数让模型基于检索结果继续作答。
    stopWhen: stepCountIs(4),
    abortSignal: abortController.signal,
    onError: ({ error }) => {
      console.warn('[ai-chat] stream error:', error?.message || error)
    },
  })

  await result.pipeUIMessageStreamToResponse(res, {
    sendReasoning: false,
    headers: {
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    },
  })
}
