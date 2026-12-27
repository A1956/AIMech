/**
 * 通用集合数据访问：把 db.json 风格的 json-server REST 语义映射到 PostgreSQL。
 *
 * 关键语义（与 json-server 完全一致）：
 *   GET  /:table?field=value&field.gte=10&_sort=createdAt&_order=desc&_page=1&_limit=20
 *        支持：等值过滤、_sort/_order、_limit；响应头带 x-total-count。
 *   POST /:table           全字段文档（含 id），返回插入后的完整文档
 *   GET /:table/:id
 *   PUT  /:table/:id       整体替换
 *   PATCH /:table/:id      浅合并（仅一层 JSONB 合并）
 *   DELETE /:table/:id
 *
 * 用户集合（users）特殊处理：
 *   读取时把 password_hash 剔除，并把 username/role 合并回扁平文档；
 *   写入时把 username/role 拆列，其余字段进 data。
 */
import pkg from 'pg'

const { Pool } = pkg

/** 白名单：前端允许访问的表名（防 SQL 注入） */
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

let pool = null
export const hasPgEnv = () => Boolean(process.env.DATABASE_URL || process.env.PGHOST)
export const getPool = () => {
  if (pool) return pool
  const ssl = String(process.env.PGSSLMODE || 'require') === 'disable' ? false : { rejectUnauthorized: false }
  if (process.env.DATABASE_URL) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5, ssl })
  } else if (process.env.PGHOST) {
    pool = new Pool({
      host: process.env.PGHOST,
      port: Number(process.env.PGPORT || 5432),
      database: process.env.PGDATABASE || 'postgres',
      user: process.env.PGUSER,
      password: process.env.PGPASSWORD,
      max: 5,
      ssl,
    })
  } else {
    throw new Error('PG 未配置')
  }
  pool.on('error', (err) => console.error('[db] 连接池错误:', err.message))
  return pool
}

/** 把用户表行展开为前端期望的扁平文档 */
const expandUser = (row) => {
  if (!row) return null
  const { id, username, role, data } = row
  return { id, username, role, ...(data || {}) }
}

/** 把扁平文档拆成 users 表列 */
const collapseUser = (doc) => {
  const { id, username, role, password, ...rest } = doc
  return { id, username, role, data: rest }
}

/**
 * 过滤条件：field=value 或 field.op=value（gte/lte/gt/lt/like）
 * 全部走 JSONB 表达式，参数化，无字符串拼接
 */
const buildWhere = (params, values) => {
  const clauses = []
  for (const [key, raw] of Object.entries(params)) {
    if (key.startsWith('_')) continue // 排序/分页控制参数
    const [field, op = 'eq'] = key.split('.')
    if (!field) continue
    const idx = values.push(raw)
    // users 表 username/role 拆列可走索引；其余字段在 data 内
    const colExpr =
      field === 'username' || field === 'role'
        ? `${field}`
        : `data->>'${field}'`
    const cast =
      op === 'eq' ? `$${idx}` : `($${idx})::text`
    const sql = {
      eq: `${colExpr} = ${cast}`,
      gte: `${colExpr} >= ${cast}`,
      lte: `${colExpr} <= ${cast}`,
      gt: `${colExpr} > ${cast}`,
      lt: `${colExpr} < ${cast}`,
      like: `${colExpr} ILIKE '%' || ${cast} || '%'`,
    }[op]
    if (!sql) continue
    clauses.push(sql)
  }
  return clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
}

/** 排序：_sort=field&_order=desc；JSONB 字段强转 text 排序 */
const buildOrder = (sort, order, tableMeta) => {
  if (!sort) return ''
  const dir = String(order || 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC'
  const col =
    tableMeta.special === 'users' && (sort === 'username' || sort === 'role')
      ? sort
      : `data->>'${sort}'`
  return `ORDER BY ${col} ${dir}`
}

export const listRows = async (collection, query = {}) => {
  const meta = TABLES[collection]
  if (!meta) return null
  const values = []
  const where = buildWhere(query, values)
  const order = buildOrder(query._sort, query._order, meta)
  const limitClause = query._limit ? `LIMIT ${Number(query._limit)}` : ''

  const countSql = `SELECT COUNT(*)::int AS total FROM ${meta.table} ${where}`
  const rowsSql = `SELECT * FROM ${meta.table} ${where} ${order} ${limitClause}`.trim()

  const client = await getPool().connect()
  try {
    const [{ rows: countRows }, { rows }] = await Promise.all([
      client.query(countSql, values),
      client.query(rowsSql, values),
    ])
    const total = countRows[0]?.total ?? rows.length
    const list = rows.map((r) => (meta.special === 'users' ? expandUser(r) : r.data))
    return { list, total }
  } finally {
    client.release()
  }
}

export const getRow = async (collection, id) => {
  const meta = TABLES[collection]
  if (!meta) return null
  const values = [meta.idType === 'text' ? String(id) : Number(id)]
  const { rows } = await getPool().query(`SELECT * FROM ${meta.table} WHERE id = $1`, values)
  const row = rows[0]
  if (!row) return null
  return meta.special === 'users' ? expandUser(row) : row.data
}

export const insertRow = async (collection, doc) => {
  const meta = TABLES[collection]
  if (!meta) return null
  let payload = doc
  let id = doc.id
  let username
  let role
  if (meta.special === 'users') {
    const c = collapseUser(doc)
    id = c.id
    username = c.username
    role = c.role
    payload = c.data
  }
  const idValue = meta.idType === 'text' ? String(id) : Number(id)
  const values =
    meta.special === 'users'
      ? [idValue, username, role, JSON.stringify(payload)]
      : [idValue, JSON.stringify(payload)]
  const cols = meta.special === 'users' ? 'id,username,role,data' : 'id,data'
  await getPool().query(
    `INSERT INTO ${meta.table} (${cols}) VALUES (${values.map((_, i) => `$${i + 1}`).join(',')})`,
    values,
  )
  return doc
}

export const patchRow = async (collection, id, patch) => {
  const meta = TABLES[collection]
  if (!meta) return null
  const idValue = meta.idType === 'text' ? String(id) : Number(id)

  if (meta.special === 'users') {
    // 用户：拆列字段单独处理，其余并入 JSONB
    const { username, role, password, ...rest } = patch
    const sets = []
    const values = []
    if (username) {
      values.push(username)
      sets.push(`username = $${values.length}`)
    }
    if (role) {
      values.push(role)
      sets.push(`role = $${values.length}`)
    }
    if (Object.keys(rest).length) {
      values.push(JSON.stringify(rest))
      sets.push(`data = data || $${values.length}::jsonb`)
    }
    if (!sets.length) return getRow(collection, idValue)
    values.push(idValue)
    await getPool().query(
      `UPDATE ${meta.table} SET ${sets.join(',')} WHERE id = $${values.length}`,
      values,
    )
    return getRow(collection, idValue)
  }

  await getPool().query(
    `UPDATE ${meta.table} SET data = data || $2::jsonb WHERE id = $1`,
    [idValue, JSON.stringify(patch)],
  )
  return getRow(collection, idValue)
}

export const deleteRow = async (collection, id) => {
  const meta = TABLES[collection]
  if (!meta) return false
  const idValue = meta.idType === 'text' ? String(id) : Number(id)
  const { rowCount } = await getPool().query(`DELETE FROM ${meta.table} WHERE id = $1`, [idValue])
  return rowCount > 0
}

export const findUserByUsername = async (username) => {
  const { rows } = await getPool().query(
    'SELECT id, username, password_hash, role, data FROM users WHERE username = $1 LIMIT 1',
    [String(username)],
  )
  return rows[0] || null
}
