import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { handleAiChat } from './ai-chat.mjs'
import { handleAiStructure } from './ai-structure.mjs'

const require = createRequire(import.meta.url)
const HOST = '127.0.0.1'
const MAX_BODY_BYTES = 1024 * 1024
const MAX_CHAT_BYTES = 12 * 1024 * 1024
const MAX_ASR_BYTES = 1024 * 1024
const ASR_SAMPLE_RATE = 16000
const UPSTREAM_TIMEOUT_MS = 90000
const DEFAULT_ALLOWED_ORIGINS = [
  'http://127.0.0.1:5280',
  'http://localhost:5280',
  'http://127.0.0.1:4180',
  'http://localhost:4180',
]

const sendJson = (res, status, payload) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(payload))
}

const readJson = async (req, limit = MAX_BODY_BYTES) => {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) {
      throw Object.assign(new Error('Request body too large'), { statusCode: 413 })
    }
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 })
  }
}

const readBinary = async (req, limit = MAX_ASR_BYTES) => {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) {
      throw Object.assign(new Error('Audio too large'), { statusCode: 413, code: 'too_large' })
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

const DEFAULT_SHERPA_DIR = path.resolve(process.cwd(), 'models/paraformer-zh-small')
let sherpaRecognizer = null
let sherpaRecognizerDir = ''

const getSherpaDir = (config) =>
  path.resolve(config.SHERPA_MODEL_DIR?.trim() || DEFAULT_SHERPA_DIR)

const sherpaModelReady = (config) => {
  const dir = getSherpaDir(config)
  return existsSync(path.join(dir, 'model.int8.onnx')) && existsSync(path.join(dir, 'tokens.txt'))
}

const getSherpaRecognizer = (config) => {
  const dir = getSherpaDir(config)
  if (sherpaRecognizer && sherpaRecognizerDir === dir) return sherpaRecognizer
  const sherpa = require('sherpa-onnx-node')
  sherpaRecognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: ASR_SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      paraformer: { model: path.join(dir, 'model.int8.onnx') },
      tokens: path.join(dir, 'tokens.txt'),
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
  })
  sherpaRecognizerDir = dir
  return sherpaRecognizer
}

const transcribeSherpa = (config, pcm) => {
  const count = Math.floor(pcm.length / 2)
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i += 1) samples[i] = pcm.readInt16LE(i * 2) / 32768
  const recognizer = getSherpaRecognizer(config)
  const stream = recognizer.createStream()
  try {
    stream.acceptWaveform({ sampleRate: ASR_SAMPLE_RATE, samples })
    recognizer.decode(stream)
    return String(recognizer.getResult(stream).text || '').trim()
  } finally {
    stream.free()
  }
}

const isValidVisionMessage = (message) => {
  if (!message || !['system', 'user', 'assistant'].includes(message.role)) return false
  const content = message.content
  if (typeof content === 'string') return content.length <= 4000
  if (!Array.isArray(content) || !content.length || content.length > 6) return false
  return content.every((part) => {
    if (!part || typeof part !== 'object') return false
    if (part.type === 'text') return typeof part.text === 'string' && part.text.length <= 4000
    if (part.type === 'image_url') {
      const url = part.image_url?.url
      return (
        typeof url === 'string' &&
        /^data:image\/(png|jpeg|jpg|webp);base64,/.test(url) &&
        url.length < 4 * 1024 * 1024
      )
    }
    return false
  })
}

const providerUrl = (baseUrl, path) => {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}/${path}`)
  const isLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
    throw new Error('Provider URL must use HTTPS')
  }
  return url
}

const relay = async (res, url, apiKey, body) => {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS)
  res.once('close', () => {
    if (!res.writableEnded) controller.abort()
  })

  try {
    const headers = { 'Content-Type': 'application/json' }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`
    const upstream = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    res.writeHead(upstream.status, {
      'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    })
    if (!upstream.body) {
      res.end()
      return
    }
    await pipeline(Readable.fromWeb(upstream.body), res)
  } catch (error) {
    if (res.headersSent) {
      if (!res.destroyed) res.destroy()
    } else if (!res.destroyed) {
      const timedOut = error.name === 'AbortError'
      sendJson(res, timedOut ? 504 : 502, {
        error: { message: timedOut ? 'Upstream request timed out' : 'Upstream request failed' },
      })
    }
  } finally {
    clearTimeout(timeout)
  }
}

export const createLlmProxyServer = (config = process.env) => {
  const allowedOrigins = new Set(
    (config.LLM_PROXY_ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS.join(','))
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  )

  return createServer(async (req, res) => {
    const pathname = new URL(req.url, `http://${HOST}`).pathname
    const origin = req.headers.origin
    if (origin && !allowedOrigins.has(origin)) {
      sendJson(res, 403, { error: { message: 'Origin not allowed' } })
      return
    }

    if (req.method === 'GET' && pathname === '/llm/vision/status') {
      const apiKey = config.VISION_API_KEY?.trim() || config.DEEPSEEK_API_KEY?.trim()
      sendJson(res, 200, {
        enabled: Boolean(apiKey && config.VISION_MODEL?.trim()),
        model: config.VISION_MODEL?.trim() || '',
      })
      return
    }

    if (req.method === 'GET' && pathname === '/llm/asr/status') {
      const sherpa = sherpaModelReady(config)
      sendJson(res, 200, { sherpa, provider: sherpa ? 'sherpa' : '' })
      return
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { error: { message: 'Method not allowed' } })
      return
    }

    try {
      if (pathname === '/llm/asr/sherpa') {
        if (!sherpaModelReady(config)) {
          sendJson(res, 503, {
            error: { code: 'model_missing', message: 'Local ASR model is missing' },
          })
          return
        }
        const pcm = await readBinary(req)
        if (pcm.length < ASR_SAMPLE_RATE * 2 * 0.3) {
          sendJson(res, 400, { error: { code: 'audio_too_short', message: '录音太短' } })
          return
        }
        const text = transcribeSherpa(config, pcm)
        sendJson(res, 200, { text })
        return
      }

      const body = await readJson(req, MAX_CHAT_BYTES)

      if (pathname === '/llm/vision/analyze') {
        const apiKey = config.VISION_API_KEY?.trim() || config.DEEPSEEK_API_KEY?.trim()
        const model = config.VISION_MODEL?.trim()
        if (!apiKey || !model) {
          sendJson(res, 503, {
            error: { code: 'vision_not_configured', message: 'Vision model is not configured' },
          })
          return
        }
        if (
          !Array.isArray(body.messages) ||
          !body.messages.length ||
          body.messages.length > 16 ||
          !body.messages.every(isValidVisionMessage)
        ) {
          sendJson(res, 400, { error: { message: 'Invalid vision messages' } })
          return
        }
        const baseUrl =
          config.VISION_BASE_URL?.trim() ||
          config.DEEPSEEK_BASE_URL ||
          'https://api.deepseek.com'
        await relay(res, providerUrl(baseUrl, 'chat/completions'), apiKey, {
          model,
          messages: body.messages,
          temperature: 0.3,
          stream: true,
        })
        return
      }

      if (pathname === '/llm/ai/chat') {
        await handleAiChat(config, body, res)
        return
      }

      if (pathname === '/llm/ai/structure') {
        await handleAiStructure(config, body, res)
        return
      }

      if (pathname === '/llm/chat/completions') {
        const apiKey = config.DEEPSEEK_API_KEY?.trim()
        if (!apiKey) {
          sendJson(res, 503, {
            error: { code: 'not_configured', message: 'DeepSeek is not configured' },
          })
          return
        }

        if (
          !Array.isArray(body.messages) ||
          body.messages.length > 32 ||
          body.messages.some(
            (message) =>
              !message ||
              !['system', 'user', 'assistant'].includes(message.role) ||
              typeof message.content !== 'string',
          )
        ) {
          sendJson(res, 400, { error: { message: 'Invalid messages' } })
          return
        }
        const baseUrl = config.DEEPSEEK_BASE_URL || 'https://api.deepseek.com'
        await relay(res, providerUrl(baseUrl, 'chat/completions'), apiKey, {
          model: config.DEEPSEEK_MODEL || 'deepseek-chat',
          messages: body.messages,
          temperature: 0.3,
          stream: true,
        })
        return
      }

      if (pathname === '/llm/tts/speech') {
        const baseUrl = config.TTS_BASE_URL?.trim()
        if (!baseUrl) {
          sendJson(res, 503, { error: { code: 'not_configured', message: 'TTS is not configured' } })
          return
        }
        if (typeof body.input !== 'string' || !body.input.trim() || body.input.length > 4096) {
          sendJson(res, 400, { error: { message: 'Invalid speech input' } })
          return
        }
        await relay(
          res,
          providerUrl(baseUrl, 'audio/speech'),
          config.TTS_API_KEY?.trim(),
          {
            model: config.TTS_MODEL || 'tts-1',
            voice: typeof body.voice === 'string' ? body.voice : 'alloy',
            input: body.input,
            speed: Number.isFinite(Number(body.speed)) ? Number(body.speed) : 1,
            response_format: 'mp3',
          },
        )
        return
      }

      sendJson(res, 404, { error: { message: 'Not found' } })
    } catch (error) {
      if (!res.headersSent && !res.destroyed) {
        sendJson(res, error.statusCode || 500, {
          error: {
            message: error.statusCode === 413 ? 'Request body too large' : 'Invalid proxy request',
          },
        })
      }
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.LLM_PROXY_PORT || 3002)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('LLM_PROXY_PORT must be an integer from 1 to 65535')
  }

  createLlmProxyServer().listen(port, HOST, () => {
    process.stdout.write(`LLM proxy listening on http://${HOST}:${port}\n`)
  })
}
