import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { createLlmProxyServer } from './llm-proxy.mjs'
import { searchCases, searchMechKnowledge } from './ai-chat.mjs'

const HOST = '127.0.0.1'
const CASES_DB = path.resolve(process.cwd(), 'mock/db.json')

const listen = async (server) => {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, HOST, resolve)
  })
  return `http://${HOST}:${server.address().port}`
}

const close = async (server) => {
  if (!server.listening) return
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
    server.closeAllConnections()
  })
}

const readBody = async (req) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

test('searchCases hits the real case library case-insensitively', async () => {
  const hits = await searchCases('壁虎')
  assert.ok(hits.length >= 1)
  assert.equal(hits[0].id, 1)
})

test('searchCases clamps the limit and returns [] on miss / invalid input / broken db', async () => {
  const limited = await searchCases('结构', 99)
  assert.ok(limited.length <= 5)
  assert.ok(limited.length >= 1)

  assert.deepEqual(await searchCases('不存在的检索词xyzzy'), [])
  assert.deepEqual(await searchCases(''), [])
  assert.deepEqual(await searchCases('a'.repeat(51)), [])
  assert.deepEqual(await searchCases('壁虎', 3, path.join(CASES_DB, 'missing.json')), [])
})

test('searchMechKnowledge returns mechanical details and enforces safe limits', () => {
  const hits = searchMechKnowledge('指南车', 1)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].name, '指南车')
  assert.ok(hits[0].principle)
  assert.ok(hits[0].applications.length > 0)

  assert.deepEqual(searchMechKnowledge(''), [])
  assert.deepEqual(searchMechKnowledge('x'.repeat(51)), [])
  assert.ok(searchMechKnowledge('齿轮', 99).length <= 5)
})

test('reports not_configured without a server key and rejects invalid messages with one', async (t) => {
  const proxy = createLlmProxyServer({})
  const proxyUrl = await listen(proxy)
  t.after(() => close(proxy))

  const unconfigured = await fetch(`${proxyUrl}/llm/ai/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] }),
  })
  assert.equal(unconfigured.status, 503)
  assert.equal((await unconfigured.json()).error.code, 'not_configured')

  const secured = createLlmProxyServer({
    DEEPSEEK_API_KEY: 'test-only-key',
    DEEPSEEK_BASE_URL: `http://${HOST}:1`,
  })
  const securedUrl = await listen(secured)
  t.after(() => close(secured))

  const notArray = await fetch(`${securedUrl}/llm/ai/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: 'nope' }),
  })
  assert.equal(notArray.status, 400)

  const systemRole = await fetch(`${securedUrl}/llm/ai/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'system', content: 'spoofed' }] }),
  })
  assert.equal(systemRole.status, 400)

  const empty = await fetch(`${securedUrl}/llm/ai/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [] }),
  })
  assert.equal(empty.status, 400)
})

test('streams a UI message stream through an OpenAI-compatible upstream', async (t) => {
  let received
  const chunk = (delta, finish) =>
    `data: ${JSON.stringify({
      id: 'chatcmpl-1',
      object: 'chat.completion.chunk',
      created: 1700000000,
      model: 'test-model',
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`

  const upstream = createServer(async (req, res) => {
    received = { authorization: req.headers.authorization, body: await readBody(req) }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(chunk({ role: 'assistant', content: '' }, null))
    res.write(chunk({ content: '你好' }, null))
    res.write(chunk({}, 'stop'))
    res.end('data: [DONE]\n\n')
  })
  const upstreamUrl = await listen(upstream)

  const proxy = createLlmProxyServer({
    DEEPSEEK_API_KEY: 'test-only-key',
    DEEPSEEK_BASE_URL: upstreamUrl,
    DEEPSEEK_MODEL: 'test-model',
    AI_CASES_DB: CASES_DB,
  })
  const proxyUrl = await listen(proxy)
  t.after(async () => {
    await close(proxy)
    await close(upstream)
  })

  const response = await fetch(`${proxyUrl}/llm/ai/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: '你好' }] }),
  })

  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/event-stream')
  const body = await response.text()
  assert.ok(body.includes('"type":"text-delta"'))
  assert.ok(body.includes('你好'))
  assert.ok(body.includes('"type":"finish"'))
  assert.equal(received.authorization, 'Bearer test-only-key')
  assert.equal(received.body.model, 'test-model')
  assert.ok(Array.isArray(received.body.tools))
})

test('handleAiChat injects the server-side system prompt with the case catalog', async (t) => {
  const chunk = (delta, finish) =>
    `data: ${JSON.stringify({
      id: 'chatcmpl-1',
      object: 'chat.completion.chunk',
      created: 1700000000,
      model: 'test-model',
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`

  let received
  const upstream = createServer(async (req, res) => {
    received = { body: await readBody(req) }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(chunk({ role: 'assistant', content: '' }, null))
    res.write(chunk({ content: 'ok' }, null))
    res.write(chunk({}, 'stop'))
    res.end('data: [DONE]\n\n')
  })
  const upstreamUrl = await listen(upstream)

  const proxy = createLlmProxyServer({
    DEEPSEEK_API_KEY: 'test-only-key',
    DEEPSEEK_BASE_URL: upstreamUrl,
    DEEPSEEK_MODEL: 'test-model',
    AI_CASES_DB: CASES_DB,
  })
  const proxyUrl = await listen(proxy)
  t.after(async () => {
    await close(proxy)
    await close(upstream)
  })

  const response = await fetch(`${proxyUrl}/llm/ai/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: '壁虎为什么能爬墙' }] }),
  })
  assert.equal(response.status, 200)
  await response.text()

  const system = received.body.messages[0]
  assert.equal(system.role, 'system')
  assert.ok(system.content.includes('小智'))
  assert.ok(system.content.includes('案例库目录'))
  assert.ok(system.content.includes('searchCases'))
  const last = received.body.messages.at(-1)
  assert.equal(last.role, 'user')
  assert.equal(last.content, '壁虎为什么能爬墙')
})
