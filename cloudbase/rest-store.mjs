/**
 * CloudBase PostgreSQL Data API（PostgREST）存储适配层。
 * 与 pg-store.mjs 暴露相同接口，供 server.mjs 在「无公网/内网 PG 直连」时使用：
 *   - 鉴权：Authorization: Bearer <API Key（service_role 级）>
 *   - 域名：https://<envId>.api.tcloudbasegateway.com/v1/rdb/rest/<table>
 *   - 表结构：非 users 表为 (id, data jsonb)，users 为 (id, username, password_hash, role, data jsonb)
 * 小数据量场景下，列表过滤/排序/分页在 Node 侧完成，避免复杂 PostgREST 语法。
 */

export const TABLES = {
  users: { table: 'users', idType: 'bigint', special: 'users' },
  cases: { table: 'cases', idType: 'bigint' },
  conversations: { table: 'conversations', idType: 'bigint' },
  messages: { table: 'messages', idType: 'bigint' },
  courses: { table: 'courses', idType: 'bigint' },
  favorites: { table: 'favorites', idType: 'bigint' },
  records: { table: 'records', idType: 'bigint' },
  videos: { table: 'videos', idType: 'bigint' },
  questionStats: { table: 'question_stats', idType: 'bigint' },
  knowledgeWeakness: { table: 'knowledge_weakness', idType: 'bigint' },
  questions: { table: 'questions', idType: 'bigint' },
  papers: { table: 'papers', idType: 'bigint' },
  quizAttempts: { table: 'quiz_attempts', idType: 'bigint' },
  pointLogs: { table: 'point_logs', idType: 'bigint' },
  pointOrders: { table: 'point_orders', idType: 'text' },
  teachingRecords: { table: 'teaching_records', idType: 'bigint' },
  tutoringRecords: { table: 'tutoring_records', idType: 'bigint' },
}

const env = () => process.env.CLOUDBASE_ENV_ID || process.env.CB_ENV_ID || ''
const apiKey = () => process.env.CLOUDBASE_API_KEY || ''
const base = () => `https://${env()}.api.tcloudbasegateway.com/v1/rdb/rest`

export const hasRestEnv = () => Boolean(apiKey() && env())

const headers = (extra = {}) => ({
  Authorization: `Bearer ${apiKey()}`,
  Accept: 'application/json',
  'Content-Type': 'application/json',
  ...extra,
})

const req = async (method, pathAndQuery, body, extraHeaders) => {
  const r = await fetch(base() + pathAndQuery, {
    method,
    headers: headers(extraHeaders),
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { /* ignore */ }
  if (!r.ok) {
    const msg = (json && (json.message || json.error || json.code)) || r.statusText
    const err = new Error(`${method} ${pathAndQuery} -> ${r.status} ${msg}`)
    err.statusCode = r.status
    throw err
  }
  return { json, headers: r.headers }
}

const q = (v) => encodeURIComponent(String(v))

const expandUser = (row) => {
  if (!row) return null
  const { id, username, role, data } = row
  return { id, username, role, ...(data || {}) }
}

const collapseUser = (doc) => {
  const { id, username, role, password, password_hash, ...rest } = doc
  return { id: Number(id), username, role: role || 'student', password_hash, data: rest }
}

const looseEq = (a, b) => {
  if (a === b) return true
  if (a == null || b == null) return false
  return String(a) === String(b)
}

/** 与 pg-store 的 listRows 语义一致 */
export const listRows = async (collection, query = {}) => {
  const meta = TABLES[collection]
  if (!meta) return { list: [], total: 0 }
  const { json } = await req('GET', `/${meta.table}?select=*`)
  let rows = Array.isArray(json) ? json : []
  let list = rows.map((r) => (meta.special === 'users' ? expandUser(r) : (r.data ? { ...r.data, id: r.id } : r)))
  // 等值过滤
  for (const [key, raw] of Object.entries(query)) {
    if (key.startsWith('_')) continue
    const field = key.split('.')[0]
    list = list.filter((doc) => looseEq(doc?.[field], raw))
  }
  const sort = query._sort
  if (sort) {
    const dir = String(query._order || 'asc').toLowerCase() === 'desc' ? -1 : 1
    list = [...list].sort((a, b) => {
      const av = a?.[sort]; const bv = b?.[sort]
      if (av === bv) return 0
      if (av == null) return 1
      if (bv == null) return -1
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir
      return String(av).localeCompare(String(bv)) * dir
    })
  }
  const limit = Number(query._limit)
  if (Number.isFinite(limit) && limit > 0) list = list.slice(0, limit)
  return { list, total: rows.length }
}

export const getRow = async (collection, id) => {
  const meta = TABLES[collection]
  if (!meta) return null
  const { json } = await req('GET', `/${meta.table}?select=*&id=eq.${q(id)}&limit=1`)
  const row = Array.isArray(json) ? json[0] : null
  if (!row) return null
  return meta.special === 'users' ? expandUser(row) : (row.data ? { ...row.data, id: row.id } : row)
}

export const findUserByUsername = async (username) => {
  const { json } = await req('GET', `/users?select=id,username,password_hash,role,data&username=eq.${q(username)}&limit=1`)
  return Array.isArray(json) ? json[0] || null : null
}

export const insertRow = async (collection, doc) => {
  const meta = TABLES[collection]
  if (!meta) return doc
  if (meta.special === 'users') {
    const c = collapseUser(doc)
    const body = { id: c.id, username: c.username, role: c.role, password_hash: c.password_hash || '', data: c.data }
    await req('POST', `/users`, body, { Prefer: 'return=representation' })
    return doc
  }
  const idValue = meta.idType === 'text' ? String(doc.id) : Number(doc.id)
  await req('POST', `/${meta.table}`, { id: idValue, data: doc }, { Prefer: 'return=representation' })
  return doc
}

export const patchRow = async (collection, id, patch) => {
  const meta = TABLES[collection]
  if (!meta) return null
  const current = await getRow(collection, id)
  if (!current) return null
  const next = { ...current, ...patch, id: current.id }
  if (meta.special === 'users') {
    const c = collapseUser(next)
    await req('PATCH', `/users?id=eq.${q(id)}`, { username: c.username, role: c.role, data: c.data }, { Prefer: 'return=representation' })
  } else {
    const idValue = meta.idType === 'text' ? String(id) : Number(id)
    await req('PATCH', `/${meta.table}?id=eq.${q(idValue)}`, { data: next }, { Prefer: 'return=representation' })
  }
  return next
}

export const deleteRow = async (collection, id) => {
  const meta = TABLES[collection]
  if (!meta) return false
  const { json } = await req('DELETE', `/${meta.table}?id=eq.${q(id)}`, undefined, { Prefer: 'return=representation' })
  return Array.isArray(json) ? json.length > 0 : true
}
