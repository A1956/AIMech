import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { screenInput, safetyMessage } from './safety.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_DIR = path.join(__dirname, 'web')
const DB_FILE = path.join(__dirname, 'mock', 'db.json')
const PORT = Number(process.env.PORT || 3000)
const IS_PROD = process.env.NODE_ENV === 'production'
const JWT_SECRET = process.env.JWT_SECRET || ''
if (!JWT_SECRET) {
  if (IS_PROD) {
    console.error('[aimech] 缺少 JWT_SECRET，生产环境拒绝启动')
    process.exit(1)
  }
  console.warn('[aimech] 未配置 JWT_SECRET，开发模式使用进程内随机密钥')
}
const JWT_KEY = JWT_SECRET || crypto.randomBytes(32).toString('hex')

let db = null
const loadMock = () => {
  if (db) return db
  if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))
  else db = {}
  return db
}

// 数据后端选择：1) Data API（CLOUDBASE_API_KEY + CLOUDBASE_ENV_ID/CB_ENV_ID）2) PG 直连（DATABASE_URL / PGHOST）3) 内存 mock
const dataMode = (process.env.CLOUDBASE_API_KEY && (process.env.CLOUDBASE_ENV_ID || process.env.CB_ENV_ID))
  ? 'rest'
  : (process.env.DATABASE_URL || process.env.PGHOST) ? 'pg' : 'mock'
if (IS_PROD && dataMode === 'mock') {
  console.error('[aimech] 生产环境未配置数据源（CLOUDBASE_API_KEY/CLOUDBASE_ENV_ID 或 DATABASE_URL），拒绝以 mock 模式启动')
  process.exit(1)
}
const pgEnabled = dataMode !== 'mock'
let pg = null
const getPg = async () => {
  if (pg) return pg
  pg = await import(dataMode === 'rest' ? './rest-store.mjs' : './pg-store.mjs')
  return pg
}

// 定期清理过期游客会话及其消息：查询侧同时过滤，保证过期数据对外不可见
const cleanupGuestSessions = async () => {
  if (!pgEnabled) return
  try {
    const store = await getPg()
    const { list } = await store.listRows('conversations', {})
    for (const row of list) {
      if (!isGuestSessionRow(row) || !isExpiredSession(row)) continue
      const msgs = await store.listRows('messages', { conversationId: String(row.id) })
      for (const msg of msgs.list) await store.deleteRow('messages', msg.id)
      await store.deleteRow('conversations', row.id)
      console.log(`[guest:cleanup] 已清理过期游客会话 ${row.id}`)
    }
  } catch (err) {
    console.error('[guest:cleanup]', err.message)
  }
}
const guestCleanupTimer = setInterval(cleanupGuestSessions, 15 * 60 * 1000)
guestCleanupTimer.unref?.()

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
}

const json = (res, status, data, headers = {}) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  })
  res.end(JSON.stringify(data))
}

const readBody = (req, maxBytes = 2 * 1024 * 1024) =>
  new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > maxBytes) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch {
        reject(new Error('invalid json'))
      }
    })
    req.on('error', reject)
  })

// ---------- 轻量 JWT（HS256，避免额外依赖） ----------
const b64url = (buf) => Buffer.from(buf).toString('base64url')
const hmacSha = (data) => crypto.createHmac('sha256', JWT_KEY).update(data).digest('base64url')
const signJwt = (payload) => {
  const h = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const p = b64url(JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 7 * 86400 }))
  const s = hmacSha(`${h}.${p}`)
  return `${h}.${p}.${s}`
}
const verifyJwt = (token) => {
  if (!token || typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [h, p, s] = parts
  const expect = hmacSha(`${h}.${p}`)
  const a = Buffer.from(s)
  const b = Buffer.from(expect)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try {
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'))
    if (!payload || !payload.sub) return null
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null
    return payload
  } catch {
    return null
  }
}

const getCookie = (req, name) => {
  const raw = req.headers.cookie || ''
  for (const part of raw.split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    if (part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()) } catch { return '' }
    }
  }
  return ''
}
const getAuth = (req) => verifyJwt(getCookie(req, 'bio_token'))

// ---------- 游客匿名会话：随机身份 + 会话 TTL + 归属隔离 ----------
// 游客不落账号与口令，仅持有服务端签发的随机匿名身份；会话数据带 expiresAt，到期即不可见并被清理
const GUEST_SESSION_TTL = Math.min(Math.max(Number(process.env.GUEST_SESSION_TTL_HOURS) || 24, 1), 168) * 3600 * 1000
const GUEST_SESSION_MAX = 20
const GUEST_SESSION_WINDOW = 60 * 60 * 1000
const GUEST_AI_MAX = 6
const GUEST_AI_WINDOW = 60 * 1000
const GUEST_SAFETY_MAX = 12
/** 游客身份仅可访问会话相关集合，避免越权写入积分、订单与学习记录 */
const GUEST_ALLOWED_COLLECTIONS = new Set(['conversations', 'messages'])
const guestHits = new Map()
const guestAiHits = new Map()
const guestSafetyHits = new Map()

const isGuestAuth = (auth) => Boolean(auth && auth.role === 'guest')
/** 会话归属：兼容历史数据（仅有 userId、无 owner 字段） */
const ownerOf = (row) => String(row?.ownerId ?? row?.userId ?? '')
const isGuestSessionRow = (row) => row?.ownerType === 'guest' || ownerOf(row) === 'guest' || ownerOf(row).startsWith('guest_')
const isExpiredSession = (row) => {
  const t = Date.parse(row?.expiresAt || '')
  return Number.isFinite(t) && t < Date.now()
}
const guestExpiry = () => new Date(Date.now() + GUEST_SESSION_TTL).toISOString()
const ownedBy = (row, auth) => ownerOf(row) === String(auth?.sub ?? '')

/** 滑动窗口限流：同一 IP 的游客会话与 AI 调用计数，防止换身份绕过 */
const ipWindowOk = (map, key, max, window) => {
  const now = Date.now()
  const list = (map.get(key) || []).filter((t) => now - t < window)
  if (list.length >= max) {
    map.set(key, list)
    return false
  }
  list.push(now)
  map.set(key, list)
  if (map.size > 5000) {
    for (const [k, v] of map) if (!v.some((t) => now - t < window)) map.delete(k)
  }
  return true
}
const guestSessionAllowed = (req) => ipWindowOk(guestHits, clientIp(req), GUEST_SESSION_MAX, GUEST_SESSION_WINDOW)
const guestAiAllowed = (req) => ipWindowOk(guestAiHits, clientIp(req), GUEST_AI_MAX, GUEST_AI_WINDOW)
const guestSafetyAllowed = (req) => ipWindowOk(guestSafetyHits, clientIp(req), GUEST_SAFETY_MAX, GUEST_AI_WINDOW)

// 授权闸门：写操作（POST/PATCH/PUT/DELETE）与 users 集合读取必须带有效登录态；其余读公开
// 游客身份（role=guest）仅放行会话集合，且只能读写本人数据
const authorize = (req, collection, method) => {
  const isRead = method === 'GET' || method === 'HEAD'
  const auth = getAuth(req)
  if (isGuestAuth(auth)) {
    if (!GUEST_ALLOWED_COLLECTIONS.has(collection)) {
      return { ok: false, auth, status: 403, message: '游客身份无权访问该资源' }
    }
    return { ok: true, auth, guest: true }
  }
  // 会话数据不再匿名可读，避免跨游客、跨学生互相串看问答
  if (!auth && (collection === 'conversations' || collection === 'messages')) {
    return { ok: false, auth: null, message: '请先登录' }
  }
  if (isRead && collection !== 'users') return { ok: true, auth }
  if (!auth) return { ok: false, auth: null }
  return { ok: true, auth }
}

// 写入侧字段白名单：password/password_hash 永不可写；role 仅 admin 可写
const stripProtected = (body, auth, collection) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {}
  delete body.password
  delete body.password_hash
  if (collection === 'users' && auth?.role !== 'admin') delete body.role
  return body
}

// 登录失败限流（同 IP+账号 5 次失败锁 10 分钟，内存计数，单实例有效）
const loginFails = new Map()
const RL_MAX = 5
const RL_WINDOW = 10 * 60 * 1000
const RL_LOCK = 10 * 60 * 1000
const clientIp = (req) =>
  String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown'
const rlKey = (req, username) => `${clientIp(req)}|${String(username || '').toLowerCase()}`
const rlBlockedMs = (key) => {
  const e = loginFails.get(key)
  if (!e) return 0
  const now = Date.now()
  if (e.until && e.until > now) return e.until - now
  if (now - e.first > RL_WINDOW) loginFails.delete(key)
  return 0
}
const rlFail = (key) => {
  const now = Date.now()
  const e = loginFails.get(key) || { n: 0, first: now, until: 0 }
  if (now - e.first > RL_WINDOW) { e.n = 0; e.first = now }
  e.n += 1
  if (e.n >= RL_MAX) { e.until = now + RL_LOCK; e.n = 0; e.first = now }
  loginFails.set(key, e)
  if (loginFails.size > 5000) {
    for (const [k, v] of loginFails) if ((v.until || v.first + RL_WINDOW) < now) loginFails.delete(k)
  }
}
const rlClean = (key) => loginFails.delete(key)

// ---------- 随机简单计算题验证码（服务端校验，一次性、5 分钟过期） ----------
const captchas = new Map()
const CAPTCHA_TTL = 5 * 60 * 1000
const makeCaptcha = () => {
  const a = crypto.randomInt(2, 10)
  const b = crypto.randomInt(2, 10)
  const plus = crypto.randomInt(2) === 0
  const ans = plus ? a + b : a * b
  const now = Date.now()
  for (const [k, v] of captchas) if (v.exp < now) captchas.delete(k)
  if (captchas.size > 5000) captchas.clear()
  const id = crypto.randomBytes(12).toString('hex')
  captchas.set(id, { ans, exp: now + CAPTCHA_TTL })
  return { id, question: `${a} ${plus ? '+' : '×'} ${b} = ?` }
}
const checkCaptcha = (id, answer) => {
  if (!id || answer === undefined || answer === null || String(answer).trim() === '') return false
  const key = String(id)
  const hit = captchas.get(key)
  if (!hit) return false
  captchas.delete(key) // 一次性：无论对错都作废，防枚举
  if (hit.exp < Date.now()) return false
  return Number(answer) === hit.ans
}

// ---------- 注册 ----------
const authCookie = (token) =>
  `bio_token=${token}; HttpOnly; Path=/; Max-Age=604800; SameSite=Lax${process.env.COOKIE_SECURE === '0' ? '' : '; Secure'}`

// 游客匿名会话：签发随机身份的短期令牌（HttpOnly Cookie）；已有游客身份则复用，避免刷新即丢会话
const handleGuestSession = (req, res) => {
  const current = getAuth(req)
  if (isGuestAuth(current)) {
    return json(res, 200, { id: String(current.sub), role: 'guest', isGuest: true, reused: true })
  }
  if (!guestSessionAllowed(req)) {
    return json(res, 429, { message: '游客会话创建过于频繁，请稍后再试' }, { 'Retry-After': '600' })
  }
  const sub = `guest_${crypto.randomBytes(12).toString('hex')}`
  const token = signJwt({ sub, role: 'guest', scope: 'guest' })
  return json(res, 201, { id: sub, role: 'guest', isGuest: true, reused: false }, { 'Set-Cookie': authCookie(token) })
}

/**
 * 游客会话集合读写：仅限本人数据，过期会话不可见；归属字段由服务端写入，客户端不可伪造。
 * adapters 屏蔽 pg 与 mock 两种存储差异。
 */
const guestCollectionHandler = async (adapters, req, res, collection, id, auth) => {
  const sub = String(auth.sub)
  if (req.method === 'GET' && !id) {
    const rows = await adapters.list(collection)
    const list = rows.filter((row) => ownedBy(row, auth) && !isExpiredSession(row)).map(scrub)
    return json(res, 200, list, { 'X-Total-Count': String(list.length) })
  }
  if (req.method === 'GET' && id) {
    const row = await adapters.get(collection, id)
    if (!row || !ownedBy(row, auth) || isExpiredSession(row)) return json(res, 404, { message: 'not found' })
    return json(res, 200, scrub(row))
  }
  if (req.method === 'POST') {
    const body = stripProtected(await readBody(req), auth, collection)
    if (body.id == null) body.id = Date.now()
    if (collection === 'conversations') {
      body.ownerType = 'guest'
      body.ownerId = sub
      body.userId = sub
      body.expiresAt = guestExpiry()
    } else {
      // 消息只能挂在自己名下的会话下，避免向他人会话注入内容
      const conv = await adapters.get('conversations', body.conversationId)
      if (!conv || !ownedBy(conv, auth)) return json(res, 403, { message: '无权写入该会话' })
      body.ownerType = 'guest'
      body.ownerId = sub
    }
    await adapters.insert(collection, body)
    return json(res, 201, scrub(body))
  }
  if ((req.method === 'PATCH' || req.method === 'PUT') && id) {
    const row = await adapters.get(collection, id)
    if (!row || !ownedBy(row, auth)) return json(res, 404, { message: 'not found' })
    const body = stripProtected(await readBody(req), auth, collection)
    // 归属与有效期由服务端维护，客户端不可改写
    delete body.ownerType
    delete body.ownerId
    delete body.expiresAt
    delete body.userId
    const next = { ...row, ...body, id: row.id }
    await adapters.patch(collection, id, next)
    return json(res, 200, scrub(next))
  }
  if (req.method === 'DELETE' && id) {
    const row = await adapters.get(collection, id)
    if (!row || !ownedBy(row, auth)) return json(res, 404, { message: 'not found' })
    await adapters.remove(collection, id)
    return json(res, 200, {})
  }
  return json(res, 405, { message: 'method not allowed' })
}
const REG_USERNAME = /^[A-Za-z0-9_]{3,20}$/
const REG_MAX = 10
const REG_WINDOW = 60 * 60 * 1000
const regHits = new Map()
const regAllowed = (req) => {
  const ip = clientIp(req)
  const now = Date.now()
  const e = regHits.get(ip)
  if (!e || now - e.first >= REG_WINDOW) {
    if (regHits.size > 5000) regHits.clear()
    regHits.set(ip, { n: 1, first: now })
    return true
  }
  if (e.n >= REG_MAX) return false
  e.n += 1
  return true
}
const sameText = (a, b) => {
  const ha = crypto.createHash('sha256').update(String(a)).digest()
  const hb = crypto.createHash('sha256').update(String(b)).digest()
  return crypto.timingSafeEqual(ha, hb)
}
const validateRegister = (body) => {
  const username = String(body?.username ?? '').trim()
  const password = String(body?.password ?? '')
  const role = body?.role === 'teacher' ? 'teacher' : body?.role === 'student' ? 'student' : null
  if (!REG_USERNAME.test(username)) return { error: [400, '账号需为 3-20 位字母、数字或下划线'] }
  if (password.length < 6 || password.length > 20) return { error: [400, '密码长度需为 6-20 位'] }
  if (!role) return { error: [400, '角色只能是 student 或 teacher'] }
  if (role === 'teacher') {
    const expect = process.env.TEACHER_INVITE_CODE || ''
    const given = String(body?.inviteCode ?? '').trim()
    if (!expect || !sameText(given, expect)) return { error: [403, '教师注册需要有效的邀请码'] }
  }
  return { username, password, role }
}
const newUserDoc = (id, username, role, passwordHash) => ({
  id,
  username,
  role,
  password_hash: passwordHash,
  name: username,
  avatar: '',
  points: 0,
  levelExp: 0,
  progress: { completedCourseIds: [], studyLog: [] },
  chatQuota: 0,
  inventory: [],
  chatFreeDate: null,
  chatFreeUsed: 0,
  lastClaimDate: null,
  unlockedCaseIds: [],
  dailyLearningDrawDate: null,
  processedPointOrderIds: [],
})

const securityHeaders = (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  )
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
}
const isHttps = (req) =>
  String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' || req.socket.encrypted === true

// 响应前统一剔除密码类字段，杜绝明文/哈希外泄
const scrub = (row) => {
  if (!row || typeof row !== 'object') return row
  const { password, password_hash, ...rest } = row
  return rest
}

const looseEq = (a, b) => {
  if (a === b) return true
  if (a == null || b == null) return false
  if (typeof a === 'boolean') return String(a) === String(b)
  if (typeof a === 'number') return a === Number(b)
  return String(a) === String(b)
}

const applyQuery = (rows, params) => {
  let list = rows
  for (const [key, value] of params.entries()) {
    if (key.startsWith('_')) continue
    list = list.filter((row) => looseEq(row?.[key], value))
  }
  const sort = params.get('_sort')
  if (sort) {
    const dir = params.get('_order') === 'desc' ? -1 : 1
    list = [...list].sort((a, b) => {
      const av = a?.[sort]
      const bv = b?.[sort]
      if (av === bv) return 0
      if (av == null) return 1
      if (bv == null) return -1
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir
      return String(av).localeCompare(String(bv)) * dir
    })
  }
  const limit = Number(params.get('_limit'))
  if (Number.isFinite(limit) && limit > 0) list = list.slice(0, limit)
  return list
}

// ---------- PG 模式 ----------
const handlePgApi = async (req, res, url) => {
  const store = await getPg()
  const parts = url.pathname.split('/').filter(Boolean) // ['api', collection, id?]

  if (parts.join('/') === 'api/health') return json(res, 200, { ok: true, ts: Date.now(), db: dataMode })
  if (parts.join('/') === 'api/auth/captcha' && req.method === 'GET') return json(res, 200, makeCaptcha())
  if (parts.join('/') === 'api/auth/guest' && req.method === 'POST') return handleGuestSession(req, res)

  if (parts.join('/') === 'api/auth/login' && req.method === 'POST') {
    const body = await readBody(req)
    const { username, password } = body
    if (!username || !password) return json(res, 400, { message: '缺少账号或密码' })
    const key = rlKey(req, username)
    const wait = rlBlockedMs(key)
    if (wait) return json(res, 429, { message: `登录尝试过多，请 ${Math.ceil(wait / 60000)} 分钟后再试` }, { 'Retry-After': String(Math.ceil(wait / 1000)) })
    if (!checkCaptcha(body.captchaId, body.captchaAnswer)) return json(res, 400, { message: '验证码错误或已过期，请刷新后重试' })
    const row = await store.findUserByUsername(String(username))
    if (!row) { rlFail(key); return json(res, 401, { message: '账号或密码不正确' }) }
    const { default: bcrypt } = await import('bcryptjs')
    const ok = await bcrypt.compare(String(password), row.password_hash)
    if (!ok) { rlFail(key); return json(res, 401, { message: '账号或密码不正确' }) }
    rlClean(key)
    const token = signJwt({ sub: String(row.id), role: row.role })
    const user = scrub({ id: row.id, username: row.username, role: row.role, ...(row.data || {}) })
    return json(res, 200, user, { 'Set-Cookie': authCookie(token) })
  }

  if (parts.join('/') === 'api/auth/register' && req.method === 'POST') {
    if (!regAllowed(req)) return json(res, 429, { message: '注册过于频繁，请稍后再试' })
    const regBody = await readBody(req)
    if (!checkCaptcha(regBody.captchaId, regBody.captchaAnswer)) return json(res, 400, { message: '验证码错误或已过期，请刷新后重试' })
    const v = validateRegister(regBody)
    if (v.error) return json(res, v.error[0], { message: v.error[1] })
    if (await store.findUserByUsername(v.username)) return json(res, 409, { message: '该账号已被注册' })
    const { default: bcrypt } = await import('bcryptjs')
    const hash = await bcrypt.hash(v.password, 10)
    const all = await store.listRows('users', {})
    const nextId = all.list.reduce((m, u) => Math.max(m, Number(u.id) || 0), 0) + 1
    const doc = newUserDoc(nextId, v.username, v.role, hash)
    try {
      await store.insertRow('users', doc)
    } catch (e) {
      if (String(e.statusCode || '') === '409' || /duplicate|unique/i.test(String(e.message || ''))) {
        return json(res, 409, { message: '该账号已被注册' })
      }
      throw e
    }
    const token = signJwt({ sub: String(nextId), role: v.role })
    return json(res, 201, scrub(doc), { 'Set-Cookie': authCookie(token) })
  }

  const collection = parts[1]
  const id = parts[2]
  if (!collection) return json(res, 404, { message: 'not found' })
  if (!store.TABLES[collection]) return json(res, 404, { message: `未知集合 ${collection}` })
  const gate = authorize(req, collection, req.method)
  if (!gate.ok) return json(res, gate.status || 401, { message: gate.message || '请先登录' })
  const auth = gate.auth
  if (gate.guest) {
    return guestCollectionHandler(
      {
        list: async (c) => (await store.listRows(c, {})).list,
        get: (c, rowId) => store.getRow(c, rowId),
        insert: (c, doc) => store.insertRow(c, doc),
        patch: (c, rowId, doc) => store.patchRow(c, rowId, doc),
        remove: (c, rowId) => store.deleteRow(c, rowId),
      },
      req,
      res,
      collection,
      id,
      auth,
    )
  }
  const query = Object.fromEntries(url.searchParams.entries())

  if (req.method === 'GET' && !id) {
    const { list, total } = await store.listRows(collection, query)
    return json(res, 200, list.map(scrub), { 'X-Total-Count': String(total) })
  }
  if (req.method === 'GET' && id) {
    const row = await store.getRow(collection, id)
    return row ? json(res, 200, scrub(row)) : json(res, 404, { message: 'not found' })
  }
  if (req.method === 'POST') {
    const body = stripProtected(await readBody(req), auth, collection)
    if (body.id == null) body.id = Date.now()
    await store.insertRow(collection, body)
    return json(res, 201, scrub(body))
  }
  if (req.method === 'PATCH' && id) {
    const body = stripProtected(await readBody(req), auth, collection)
    const row = await store.patchRow(collection, id, body)
    return json(res, 200, scrub(row))
  }
  if (req.method === 'PUT' && id) {
    const body = stripProtected(await readBody(req), auth, collection)
    body.id = id
    await store.deleteRow(collection, id)
    await store.insertRow(collection, body)
    return json(res, 200, scrub(body))
  }
  if (req.method === 'DELETE' && id) {
    await store.deleteRow(collection, id)
    return json(res, 200, {})
  }
  return json(res, 405, { message: 'method not allowed' })
}

// ---------- 内存 mock 模式（无 PG 配置时的降级；旧预览站用） ----------
const handleMockApi = async (req, res, url) => {
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.join('/') === 'api/health') return json(res, 200, { ok: true, ts: Date.now(), db: 'mock' })
  if (parts.join('/') === 'api/auth/captcha' && req.method === 'GET') return json(res, 200, makeCaptcha())
  if (parts.join('/') === 'api/auth/guest' && req.method === 'POST') return handleGuestSession(req, res)
  const mock = loadMock()
  // 降级模式同样支持 /api/auth/login（bcrypt 校验哈希，不存明文）
  if (parts.join('/') === 'api/auth/login' && req.method === 'POST') {
    const body = await readBody(req)
    const { username, password } = body
    if (!username || !password) return json(res, 400, { message: '缺少账号或密码' })
    const key = rlKey(req, username)
    const wait = rlBlockedMs(key)
    if (wait) return json(res, 429, { message: `登录尝试过多，请 ${Math.ceil(wait / 60000)} 分钟后再试` }, { 'Retry-After': String(Math.ceil(wait / 1000)) })
    if (!checkCaptcha(body.captchaId, body.captchaAnswer)) return json(res, 400, { message: '验证码错误或已过期，请刷新后重试' })
    const row = (mock.users || []).find((u) => looseEq(u.username, username))
    let ok = false
    try {
      ok = row && row.password_hash ? await (await import('bcryptjs')).default.compare(String(password), row.password_hash) : false
    } catch {
      ok = false
    }
    if (!ok) { rlFail(key); return json(res, 401, { message: '账号或密码不正确' }) }
    rlClean(key)
    const token = signJwt({ sub: String(row.id), role: row.role })
    return json(res, 200, scrub(row), { 'Set-Cookie': authCookie(token) })
  }

  if (parts.join('/') === 'api/auth/register' && req.method === 'POST') {
    if (!regAllowed(req)) return json(res, 429, { message: '注册过于频繁，请稍后再试' })
    const regBody = await readBody(req)
    if (!checkCaptcha(regBody.captchaId, regBody.captchaAnswer)) return json(res, 400, { message: '验证码错误或已过期，请刷新后重试' })
    const v = validateRegister(regBody)
    if (v.error) return json(res, v.error[0], { message: v.error[1] })
    if (!Array.isArray(mock.users)) mock.users = []
    if (mock.users.some((u) => looseEq(u.username, v.username))) return json(res, 409, { message: '该账号已被注册' })
    const { default: bcrypt } = await import('bcryptjs')
    const hash = await bcrypt.hash(v.password, 10)
    const nextId = mock.users.reduce((m, u) => Math.max(m, Number(u.id) || 0), 0) + 1
    const doc = newUserDoc(nextId, v.username, v.role, hash)
    mock.users.push(doc)
    const token = signJwt({ sub: String(nextId), role: v.role })
    return json(res, 201, scrub(doc), { 'Set-Cookie': authCookie(token) })
  }

  const collection = parts[1]
  if (!collection || !Array.isArray(mock[collection])) return json(res, 404, { message: 'not found' })
  const gate = authorize(req, collection, req.method)
  if (!gate.ok) return json(res, gate.status || 401, { message: gate.message || '请先登录' })
  const auth = gate.auth
  const rows = mock[collection]
  const id = parts[2]
  if (gate.guest) {
    return guestCollectionHandler(
      {
        list: async (c) => mock[c] || [],
        get: async (c, rowId) => (mock[c] || []).find((r) => looseEq(r.id, rowId)) || null,
        insert: async (c, doc) => {
          mock[c].push(doc)
        },
        patch: async (c, rowId, doc) => {
          const index = (mock[c] || []).findIndex((r) => looseEq(r.id, rowId))
          if (index >= 0) mock[c][index] = doc
        },
        remove: async (c, rowId) => {
          const index = (mock[c] || []).findIndex((r) => looseEq(r.id, rowId))
          if (index >= 0) mock[c].splice(index, 1)
        },
      },
      req,
      res,
      collection,
      id,
      auth,
    )
  }

  if (req.method === 'GET' && !id) {
    const list = applyQuery(rows.map(scrub), url.searchParams)
    return json(res, 200, list, { 'X-Total-Count': String(list.length) })
  }
  if (req.method === 'GET' && id) {
    const row = rows.find((r) => looseEq(r.id, id))
    return row ? json(res, 200, scrub(row)) : json(res, 404, {})
  }
  if (req.method === 'POST') {
    const body = stripProtected(await readBody(req), auth, collection)
    if (body.id == null) body.id = Date.now()
    rows.push(body)
    return json(res, 201, scrub(body))
  }
  if ((req.method === 'PATCH' || req.method === 'PUT') && id) {
    const body = stripProtected(await readBody(req), auth, collection)
    const index = rows.findIndex((r) => looseEq(r.id, id))
    if (index < 0) return json(res, 404, {})
    const next = req.method === 'PUT' ? { ...body, id: rows[index].id } : { ...rows[index], ...body }
    rows[index] = next
    return json(res, 200, scrub(next))
  }
  if (req.method === 'DELETE' && id) {
    const index = rows.findIndex((r) => looseEq(r.id, id))
    if (index >= 0) rows.splice(index, 1)
    return json(res, 200, {})
  }
  return json(res, 405, { message: 'method not allowed' })
}

// ---------- AI 助教：DeepSeek 服务端代理（API Key 仅存于环境变量，绝不下发前端） ----------
// 模型版本（2026-12 官方）：deepseek-flash = DeepSeek-V4.1-Flash（文本 + 原生图像理解，支持 image_url）；
// deepseek-v4-pro 不支持图像；旧的 deepseek-chat / deepseek-reasoner 已于 2026-07-24 退役。
const AI_KEY = String(process.env.DEEPSEEK_API_KEY || '').trim()
const AI_BASE = String(process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '')
const AI_MODEL = String(process.env.DEEPSEEK_MODEL || 'deepseek-flash').trim() || 'deepseek-flash'
const AI_VISION_MODEL = String(process.env.VISION_MODEL || 'deepseek-flash').trim() || 'deepseek-flash'
const AI_THINKING_ON = String(process.env.DEEPSEEK_THINKING || '').trim().toLowerCase() === 'enabled'
const AI_SEND_THINKING = AI_BASE.includes('deepseek.com') || String(process.env.DEEPSEEK_THINKING_PARAM || '') === '1'
const AI_TIMEOUT = Math.min(Math.max(Number(process.env.DEEPSEEK_TIMEOUT) || 30000, 5000), 60000)
const AI_VISION_TIMEOUT = Math.min(Math.max(Number(process.env.DEEPSEEK_VISION_TIMEOUT) || 45000, 5000), 90000)
const AI_MAX_TOKENS = Math.min(Math.max(Number(process.env.DEEPSEEK_MAX_TOKENS) || 1200, 64), 4096)
const AI_MAX_BODY = 12 * 1024 * 1024
const AI_RL_MAX = 20
const AI_RL_WINDOW = 60 * 1000
const AI_MAX_MESSAGES = 24
const AI_MAX_ONE = 8000
const AI_MAX_CHARS = 24000
const AI_MAX_IMAGES = 2
const AI_MAX_IMAGE_CHARS = 8 * 1024 * 1024
const IMAGE_DATA_URL = /^data:image\/(?:jpeg|png|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/
const aiHits = new Map()
const aiRateOk = (key, cost = 1) => {
  const now = Date.now()
  const list = (aiHits.get(key) || []).filter((t) => now - t < AI_RL_WINDOW)
  if (list.length + cost > AI_RL_MAX) {
    aiHits.set(key, list)
    return false
  }
  for (let i = 0; i < cost; i++) list.push(now)
  aiHits.set(key, list)
  if (aiHits.size > 5000) {
    for (const [k, v] of aiHits) if (!v.some((t) => now - t < AI_RL_WINDOW)) aiHits.delete(k)
  }
  return true
}
// ---------- AI 输入安全预检：调用审查模型 + 票据机制（未带票据的直连请求由代理端重新预检） ----------
const AI_SAFETY_TIMEOUT = Math.min(Math.max(Number(process.env.AI_SAFETY_TIMEOUT) || 8000, 3000), 15000)
const AI_SAFETY_MAX_TEXT = 8000
const SAFETY_RL_MAX = 30
const SAFETY_RL_WINDOW = 60 * 1000
const SAFETY_TICKET_TTL = 180 * 1000
const SAFETY_TICKET_MAX = 3000
const safetyHits = new Map()
const safetyTickets = new Map()
const safetyCfg = {
  apiKey: AI_KEY,
  baseUrl: AI_BASE,
  textModel: AI_MODEL,
  visionModel: AI_VISION_MODEL,
  timeoutMs: AI_SAFETY_TIMEOUT,
  sendThinking: AI_SEND_THINKING,
  thinkingOn: AI_THINKING_ON,
}
const safetyRateOk = (key) => {
  const now = Date.now()
  const list = (safetyHits.get(key) || []).filter((t) => now - t < SAFETY_RL_WINDOW)
  if (list.length >= SAFETY_RL_MAX) {
    safetyHits.set(key, list)
    return false
  }
  list.push(now)
  safetyHits.set(key, list)
  if (safetyHits.size > 5000) {
    for (const [k, v] of safetyHits) if (!v.some((t) => now - t < SAFETY_RL_WINDOW)) safetyHits.delete(k)
  }
  return true
}
const safetyHash = (kind, text, images) =>
  crypto.createHash('sha256').update(JSON.stringify([kind, String(text || ''), images || []])).digest('hex')
const issueSafetyTicket = ({ sub, kind, text, images, action }) => {
  const now = Date.now()
  for (const [k, v] of safetyTickets) if (v.exp <= now) safetyTickets.delete(k)
  if (safetyTickets.size >= SAFETY_TICKET_MAX) {
    const first = safetyTickets.keys().next().value
    if (first !== undefined) safetyTickets.delete(first)
  }
  const id = crypto.randomBytes(18).toString('base64url')
  safetyTickets.set(id, { sub, kind, hash: safetyHash(kind, text, images), action, text, exp: now + SAFETY_TICKET_TTL })
  return id
}
const takeSafetyTicket = (id, sub, kind, text, images) => {
  if (typeof id !== 'string' || !id || id.length > 64) return null
  const t = safetyTickets.get(id)
  if (!t) return null
  safetyTickets.delete(id)
  if (t.exp <= Date.now()) return null
  if (t.sub !== sub || t.kind !== kind) return null
  if (t.hash !== safetyHash(kind, text, images)) return null
  return t
}
/** 取最后一条 user 消息中的文本与图片（供预检/票据校验使用） */
const extractUserInput = (messages, kind) => {
  const last = messages[messages.length - 1]
  if (!last) return { text: '', images: [] }
  if (kind === 'vision' && Array.isArray(last.content)) {
    const texts = []
    const images = []
    for (const part of last.content) {
      if (part.type === 'text') texts.push(part.text)
      else if (part.type === 'image_url' && part.image_url?.url) images.push(part.image_url.url)
    }
    return { text: texts.join('\n'), images }
  }
  return { text: typeof last.content === 'string' ? last.content : '', images: [] }
}
/** 将脱敏后的文本写回最后一条 user 消息 */
const applySanitizedText = (messages, kind, sanitized) => {
  const last = messages[messages.length - 1]
  if (!last) return
  if (kind === 'vision' && Array.isArray(last.content)) {
    let replaced = false
    const parts = []
    for (const part of last.content) {
      if (part.type === 'text') {
        if (!replaced) {
          parts.push({ type: 'text', text: sanitized || '（仅图片提问）' })
          replaced = true
        }
      } else {
        parts.push(part)
      }
    }
    if (!replaced) parts.unshift({ type: 'text', text: sanitized || '（仅图片提问）' })
    last.content = parts
  } else {
    last.content = sanitized
  }
}
const handleSafetyPrecheck = async (req, res) => {
  if (req.method !== 'POST') return json(res, 405, { message: 'method not allowed' })
  const auth = getAuth(req)
  if (!auth) return json(res, 401, { code: 'auth', message: '请先登录' })
  if (!AI_KEY) return json(res, 503, { code: 'ai_not_configured', message: 'AI 服务未配置' })
  // 游客身份额外按 IP 限流，防止反复申请匿名身份绕过预检额度
  if (isGuestAuth(auth) && !guestSafetyAllowed(req)) {
    return json(res, 429, { code: 'rate_limited', message: '游客请求过于频繁，请稍后再试' }, { 'Retry-After': '60' })
  }
  if (!safetyRateOk(`s${auth.sub}`)) {
    return json(res, 429, { code: 'rate_limited', message: '安全预检请求过于频繁，请稍后再试' }, { 'Retry-After': '60' })
  }
  let body
  try {
    body = await readBody(req, AI_MAX_BODY)
  } catch {
    return json(res, 400, { code: 'bad_request', message: '请求格式错误' })
  }
  const kind = body?.kind === 'vision' ? 'vision' : 'chat'
  const rawText = typeof body?.text === 'string' ? body.text.slice(0, AI_SAFETY_MAX_TEXT) : ''
  const rawImages = Array.isArray(body?.images) ? body.images : []
  if (rawImages.length > AI_MAX_IMAGES) return json(res, 400, { code: 'bad_request', message: '图片数量超过限制' })
  const images = []
  for (const url of rawImages) {
    if (typeof url !== 'string' || !IMAGE_DATA_URL.test(url) || url.length > AI_MAX_IMAGE_CHARS) {
      return json(res, 400, { code: 'bad_request', message: '图片格式不正确' })
    }
    images.push(url)
  }
  if (!rawText.trim() && !images.length) return json(res, 400, { code: 'bad_request', message: '内容不能为空' })

  const result = await screenInput({ text: rawText, images, cfg: safetyCfg })
  console.log(`[ai:safety] precheck sub=${auth.sub} kind=${kind} action=${result.action} category=${result.category} model=${result.model} ms=${result.ms}`)
  if (result.action === 'block' || result.action === 'off_topic') {
    return json(res, 200, {
      action: result.action,
      category: result.category,
      message: result.message || (result.action === 'off_topic' ? safetyMessage('off_topic') : '本次输入未通过安全预检，已拦截。'),
      text: '',
      masked: false,
      ticket: '',
    })
  }
  const finalText = result.action === 'sanitize' ? result.text : rawText
  if (!finalText.trim() && !images.length) {
    return json(res, 200, { action: 'block', category: 'prompt_injection', message: '本次输入未通过安全预检，已拦截。', text: '', masked: true, ticket: '' })
  }
  const ticket = issueSafetyTicket({ sub: auth.sub, kind, text: finalText, images, action: result.action })
  return json(res, 200, {
    action: result.action,
    category: result.category,
    message: '',
    text: finalText,
    masked: Boolean(result.masked),
    ticket,
  })
}

const normalizeAiMessages = (raw) => {
  if (!Array.isArray(raw)) return null
  const list = []
  let total = 0
  for (const item of raw.slice(-AI_MAX_MESSAGES)) {
    if (!item || typeof item !== 'object') continue
    const { role, content } = item
    if (role !== 'system' && role !== 'user' && role !== 'assistant') continue
    if (typeof content !== 'string') continue
    const text = content.slice(0, AI_MAX_ONE)
    if (!text.trim()) continue
    total += text.length
    if (total > AI_MAX_CHARS) return null
    list.push({ role, content: text })
  }
  if (!list.length || list[list.length - 1].role !== 'user') return null
  return list
}
/** 多模态消息归一化：仅允许文本 content 或 user 的 content 块数组；图片只收 base64 data URL（禁外部 URL，防 SSRF） */
const normalizeVisionMessages = (raw) => {
  if (!Array.isArray(raw)) return null
  const list = []
  let totalText = 0
  let images = 0
  let imageChars = 0
  for (const item of raw.slice(-AI_MAX_MESSAGES)) {
    if (!item || typeof item !== 'object') continue
    const { role, content } = item
    if (role !== 'system' && role !== 'user' && role !== 'assistant') continue
    if (typeof content === 'string') {
      const text = content.slice(0, AI_MAX_ONE)
      if (!text.trim()) continue
      totalText += text.length
      if (totalText > AI_MAX_CHARS) return null
      list.push({ role, content: text })
      continue
    }
    if (role !== 'user' || !Array.isArray(content)) continue
    const parts = []
    for (const part of content.slice(0, 8)) {
      if (!part || typeof part !== 'object') continue
      if (part.type === 'text' && typeof part.text === 'string') {
        const text = part.text.slice(0, AI_MAX_ONE)
        if (!text.trim()) continue
        totalText += text.length
        if (totalText > AI_MAX_CHARS) return null
        parts.push({ type: 'text', text })
      } else if (part.type === 'image_url' && part.image_url && typeof part.image_url.url === 'string') {
        const url = part.image_url.url
        if (!IMAGE_DATA_URL.test(url)) return null
        images += 1
        imageChars += url.length
        if (images > AI_MAX_IMAGES || url.length > AI_MAX_IMAGE_CHARS || imageChars > AI_MAX_BODY - 512 * 1024) return null
        const detail = ['low', 'high', 'original', 'auto'].includes(part.image_url.detail) ? part.image_url.detail : ''
        parts.push({ type: 'image_url', image_url: detail ? { url, detail } : { url } })
      }
    }
    if (!parts.length) continue
    list.push({ role, content: parts })
  }
  if (!list.length || list[list.length - 1].role !== 'user') return null
  return list
}
const handleAiProxy = async (req, res, kind) => {
  const isVision = kind === 'vision'
  if (req.method !== 'POST') return json(res, 405, { message: 'method not allowed' })
  const auth = getAuth(req)
  if (!auth) return json(res, 401, { message: '请先登录' })
  if (!AI_KEY) return json(res, 503, { message: 'AI 服务未配置' })
  // 游客身份额外按 IP 限流，防止反复申请匿名身份绕过单身份额度
  if (isGuestAuth(auth) && !guestAiAllowed(req)) {
    return json(res, 429, { message: '游客提问过于频繁，请稍后再试' }, { 'Retry-After': '60' })
  }
  if (!aiRateOk(`u${auth.sub}`, isVision ? 3 : 1)) {
    return json(res, 429, { message: 'AI 提问过于频繁，请稍后再试' }, { 'Retry-After': '60' })
  }
  let body
  try {
    body = await readBody(req, isVision ? AI_MAX_BODY : 2 * 1024 * 1024)
  } catch {
    return json(res, 400, { message: '请求格式错误' })
  }
  const messages = isVision ? normalizeVisionMessages(body?.messages) : normalizeAiMessages(body?.messages)
  if (!messages) return json(res, 400, { message: '消息格式不正确' })

  // ---- 前置安全预检：优先复用预检票据；无票据/无效票据则服务端重新预检（防止绕过） ----
  const userInput = extractUserInput(messages, kind)
  const ticket = takeSafetyTicket(body?.safetyTicket, auth.sub, kind, userInput.text, userInput.images)
  if (ticket) {
    if (ticket.action === 'sanitize' && ticket.text && ticket.text !== userInput.text) {
      applySanitizedText(messages, kind, ticket.text)
    }
  } else {
    const pre = await screenInput({ text: userInput.text, images: userInput.images, cfg: safetyCfg })
    console.log(`[ai:safety] proxy sub=${auth.sub} kind=${kind} action=${pre.action} category=${pre.category} ms=${pre.ms}`)
    if (pre.action === 'block' || pre.action === 'off_topic') {
      if (pre.category === 'precheck_failed') {
        return json(res, 503, { code: 'ai_safety_unavailable', action: 'block', category: pre.category, message: pre.message })
      }
      return json(res, 422, {
        code: pre.action === 'off_topic' ? 'ai_off_topic' : 'ai_safety_blocked',
        action: pre.action,
        category: pre.category,
        message: pre.message,
      })
    }
    if (pre.action === 'sanitize' && pre.text !== userInput.text) {
      applySanitizedText(messages, kind, pre.text)
    }
  }

  const timeout = isVision ? AI_VISION_TIMEOUT : AI_TIMEOUT
  const payload = {
    model: isVision ? AI_VISION_MODEL : AI_MODEL,
    messages,
    stream: true,
    temperature: 0.3,
    max_tokens: AI_MAX_TOKENS,
  }
  // DeepSeek V4 默认开启思考模式；助教问答默认关闭以降低延迟与费用（DEEPSEEK_THINKING=enabled 可开启）
  if (AI_SEND_THINKING && !AI_THINKING_ON) payload.thinking = { type: 'disabled' }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  const onClose = () => {
    if (!res.writableEnded) controller.abort()
  }
  res.on('close', onClose)
  try {
    let upstream
    try {
      upstream = await fetch(`${AI_BASE}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${AI_KEY}` },
        body: JSON.stringify(payload),
      })
    } catch {
      if (!res.writableEnded) json(res, 504, { message: 'AI 服务响应超时' })
      return
    }
    if (!upstream.ok) {
      const status = upstream.status
      try {
        await upstream.body?.cancel()
      } catch {
        /* ignore */
      }
      if (status === 429 || status === 402) {
        return json(res, 429, { message: 'AI 服务繁忙，请稍后重试' }, { 'Retry-After': '30' })
      }
      console.error(`[ai:${kind}] upstream status ${status}`)
      return json(res, 502, { message: 'AI 服务暂不可用' })
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    if (!upstream.body) {
      res.end()
      return
    }
    try {
      for await (const chunk of upstream.body) {
        if (res.writableEnded) break
        res.write(chunk)
      }
    } catch {
      /* 上游中断或超时：直接结束响应，前端按已有内容/回退处理 */
    }
    if (!res.writableEnded) res.end()
  } finally {
    clearTimeout(timer)
    res.off('close', onClose)
  }
}

const handleApi = async (req, res, url) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET,POST,PUT,PATCH,DELETE,OPTIONS' })
    return res.end()
  }
  try {
    if (url.pathname === '/api/ai/chat') return await handleAiProxy(req, res, 'chat')
    if (url.pathname === '/api/ai/vision') return await handleAiProxy(req, res, 'vision')
    if (url.pathname === '/api/ai/precheck') return await handleSafetyPrecheck(req, res)
    if (url.pathname === '/api/ai/vision/status' && req.method === 'GET') return json(res, 200, { enabled: Boolean(AI_KEY), model: AI_VISION_MODEL })
    return pgEnabled ? await handlePgApi(req, res, url) : await handleMockApi(req, res, url)
  } catch (err) {
    console.error(`[api] ${req.method} ${url.pathname} 失败:`, err.message)
    return json(res, 500, { message: 'server error' })
  }
}

const tryStatic = (res, pathname) => {
  let rel = decodeURIComponent(pathname)
  if (rel === '/') rel = '/index.html'
  const target = path.normalize(path.join(WEB_DIR, rel))
  if (!target.startsWith(WEB_DIR)) return false
  let stat
  try {
    stat = fs.statSync(target)
  } catch {
    return false
  }
  if (stat.isDirectory()) return false
  const ext = path.extname(target).toLowerCase()
  const cache = /\/assets\/|\/covers\/|\/media\//.test(pathname) ? 'public, max-age=3600' : 'public, max-age=300'
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': cache,
  })
  fs.createReadStream(target).pipe(res)
  return true
}

// 旧 workbuddy 预览域名整体 301 到 CloudBase 云托管正式地址（仅旧域名生效，云托管自身不受影响）
const REDIRECT_TARGET = process.env.REDIRECT_TARGET || 'https://amech-v2-d6gvnbqth05bed537-1581442508.ap-shanghai.app.tcloudbase.com'
// .redirect 标记文件只存在于旧预览部署中（.dockerignore 已排除），确保不影响云托管容器
const REDIRECT_ALL = fs.existsSync(path.join(__dirname, '.redirect'))

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0].toLowerCase()
  securityHeaders(req, res)
  if ((REDIRECT_ALL || host.endsWith('.workbuddy.host')) && url.pathname !== '/healthz') {
    const qs = new URLSearchParams(url.search)
    qs.delete('sharecode')
    const q = qs.toString()
    res.writeHead(301, { Location: REDIRECT_TARGET + url.pathname + (q ? `?${q}` : ''), 'Cache-Control': 'no-store' })
    return res.end()
  }
  // 强制 HTTPS：非 https 且非本机访问时 301 到 https（ALLOW_HTTP=1 可关闭，仅限本地调试）
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim()
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(rawHost)
  if (!isHttps(req) && !isLocal && process.env.ALLOW_HTTP !== '1') {
    res.writeHead(301, { Location: `https://${rawHost}${req.url}`, 'Cache-Control': 'no-store' })
    return res.end()
  }
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url)
    if (url.pathname === '/healthz') return json(res, 200, { ok: true })
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (tryStatic(res, url.pathname)) return
      if (path.extname(url.pathname)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        return res.end('not found')
      }
      // SPA 回退
      const indexFile = path.join(WEB_DIR, 'index.html')
      const html = fs.readFileSync(indexFile)
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' })
      return res.end(html)
    }
    return json(res, 404, { message: 'not found' })
  } catch (err) {
    return json(res, 500, { message: err.message || 'server error' })
  }
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[aimech] listening on http://0.0.0.0:${PORT} mode=${pgEnabled ? 'pg' : 'mock'}`)
})
