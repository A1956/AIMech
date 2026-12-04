/**
 * JSON Server 兼容层：把 /api/* 全部映射到 PostgreSQL。
 *
 * 与原 mock（json-server）保持一致的语义：
 *   - 路径前缀 /api/*，rewrite 后等价于 /:collection[/:id]
 *   - GET 列表支持 ?field=value&_sort&_order&_limit，响应头带 x-total-count
 *   - POST/PUT/PATCH/DELETE 通用
 *
 * 新增：POST /api/auth/login
 *   body: { username, password }
 *   返回：与用户文档一致（不含 password_hash）；成功时 Set-Cookie: bio_token=<jwt>
 *
 * 环境变量：
 *   DATABASE_URL        必填（Neon / Supabase / 任意 Postgres）
 *   JWT_SECRET          必填（线上必须强随机；本地可临时给默认）
 *   PORT                默认 3001
 *   ALLOWED_ORIGINS     默认本机 origin 列表
 */
import { createServer } from 'node:http'
import { URL } from 'node:url'
import pkg from 'pg'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import {
  TABLES,
  listRows,
  getRow,
  insertRow,
  patchRow,
  deleteRow,
} from './db-store.mjs'

const { Pool } = pkg

const PORT = Number(process.env.PORT || 3001)
const HOST = process.env.HOST || '0.0.0.0'
const JWT_SECRET = process.env.JWT_SECRET || 'dev-insecure-secret-change-me'
const DEFAULT_ORIGINS = [
  'http://127.0.0.1:5280',
  'http://localhost:5280',
  'http://127.0.0.1:4180',
  'http://localhost:4180',
]
const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',')
  : DEFAULT_ORIGINS

const sendJson = (res, status, payload, headers = {}) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  })
  res.end(JSON.stringify(payload))
}

const readBody = async (req, limit = 1024 * 1024) => {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error('body too large'), { statusCode: 413 })
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    throw Object.assign(new Error('invalid json'), { statusCode: 400 })
  }
}

/** 登录：bcrypt 校验 + JWT 签发 */
const handleLogin = async (req, res) => {
  const body = await readBody(req)
  const { username, password } = body
  if (!username || !password) return sendJson(res, 400, { message: '缺少账号或密码' })

  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
  try {
    const { rows } = await pool.query(
      'SELECT id, username, password_hash, role, data FROM users WHERE username = $1 LIMIT 1',
      [username],
    )
    const row = rows[0]
    if (!row) return sendJson(res, 401, { message: '账号或密码不正确' })

    const ok = await bcrypt.compare(password, row.password_hash)
    if (!ok) return sendJson(res, 401, { message: '账号或密码不正确' })

    const token = jwt.sign({ sub: String(row.id), role: row.role }, JWT_SECRET, {
      expiresIn: '7d',
    })
    const user = { id: row.id, username: row.username, role: row.role, ...(row.data || {}) }
    sendJson(res, 200, user, {
      'Set-Cookie': `bio_token=${token}; HttpOnly; Path=/; Max-Age=604800; SameSite=Lax`,
    })
  } finally {
    await pool.end()
  }
}

const handle = async (req, res) => {
  const origin = req.headers.origin
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Credentials', 'true')
    res.setHeader('Vary', 'Origin')
  }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')

  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    return res.end()
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  const parts = url.pathname.split('/').filter(Boolean) // ['api', collection, id?]

  // 健康检查
  if (parts.join('/') === 'health') {
    return sendJson(res, 200, { ok: true, ts: Date.now() })
  }

  // 登录特例
  if (parts.join('/') === 'auth/login' && req.method === 'POST') {
    return handleLogin(req, res)
  }

  const collection = parts[1]
  const id = parts[2]
  if (!collection) {
    return sendJson(res, 404, { message: 'not found' })
  }
  if (!TABLES[collection]) {
    return sendJson(res, 404, { message: `未知集合 ${collection}` })
  }

  const query = Object.fromEntries(url.searchParams.entries())

  try {
    if (req.method === 'GET' && !id) {
      const { list, total } = await listRows(collection, query)
      return sendJson(res, 200, list, { 'X-Total-Count': String(total) })
    }
    if (req.method === 'GET' && id) {
      const row = await getRow(collection, id)
      if (!row) return sendJson(res, 404, { message: 'not found' })
      return sendJson(res, 200, row)
    }
    if (req.method === 'POST') {
      const body = await readBody(req)
      if (!body.id) body.id = Date.now()
      await insertRow(collection, body)
      return sendJson(res, 201, body)
    }
    if (req.method === 'PATCH' && id) {
      const body = await readBody(req)
      const row = await patchRow(collection, id, body)
      return sendJson(res, 200, row)
    }
    if (req.method === 'PUT' && id) {
      // PUT 整体替换：先删再插
      const body = await readBody(req)
      body.id = id
      await deleteRow(collection, id)
      await insertRow(collection, body)
      return sendJson(res, 200, body)
    }
    if (req.method === 'DELETE' && id) {
      await deleteRow(collection, id)
      return sendJson(res, 200, {})
    }
    return sendJson(res, 405, { message: 'method not allowed' })
  } catch (err) {
    const status = err.statusCode || 500
    console.error(`[db-server] ${req.method} ${url.pathname} 失败:`, err.message)
    return sendJson(res, status, { message: err.message || 'server error' })
  }
}

createServer((req, res) => handle(req, res)).listen(PORT, HOST, () => {
  console.log(`[db-server] 已启动 http://${HOST}:${PORT}  （DATABASE_URL=${process.env.DATABASE_URL ? '已配置' : '未配置'}）`)
})
