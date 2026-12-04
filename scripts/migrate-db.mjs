/**
 * 一次性迁移：mock/db.json → PostgreSQL
 *
 * 用法：
 *   DATABASE_URL=postgres://user:pass@host/db  node scripts/migrate-db.mjs
 *
 * 行为：
 *   1. 自动建表（执行 db/schema.sql），幂等；
 *   2. 读取 mock/db.json，把每个集合按 schema 中的表写入；
 *   3. users 集合特殊处理：username / role 拆列，password 明文就地 bcrypt 哈希化，
 *      其余字段全部并入 data JSONB；
 *   4. 重复运行：ON CONFLICT DO UPDATE（覆盖式同步），可安全重跑。
 */
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pkg from 'pg'
import bcrypt from 'bcryptjs'

const { Client } = pkg

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DATABASE_URL = process.env.DATABASE_URL
if (!DATABASE_URL) {
  console.error('[migrate] 缺少环境变量 DATABASE_URL')
  process.exit(1)
}

/** json-server 集合名 → (schema 表名, id 列类型) */
const TABLES = {
  users: { table: 'users', idType: 'bigint' },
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

const client = new Client({ connectionString: DATABASE_URL })

const run = async () => {
  await client.connect()
  console.log('[migrate] 已连接')

  // 1. 建表
  const schema = await readFile(resolve(root, 'db/schema.sql'), 'utf8')
  await client.query(schema)
  console.log('[migrate] schema 已就绪')

  // 2. 读 db.json
  const raw = await readFile(resolve(root, 'mock/db.json'), 'utf8')
  const db = JSON.parse(raw)

  for (const [collection, conf] of Object.entries(TABLES)) {
    const rows = db[collection]
    if (!Array.isArray(rows)) {
      console.warn(`[migrate] 跳过非数组集合: ${collection}`)
      continue
    }
    const { table, idType } = conf

    if (table === 'users') {
      // 用户特殊：拆列 + 密码哈希
      for (const u of rows) {
        const { id, username, password, role, ...rest } = u
        const hash = await bcrypt.hash(password || '', 10)
        await client.query(
          `INSERT INTO users (id, username, password_hash, role, data)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (id) DO UPDATE SET
             username = EXCLUDED.username,
             password_hash = EXCLUDED.password_hash,
             role = EXCLUDED.role,
             data = EXCLUDED.data`,
          [id, username, hash, role, JSON.stringify(rest)],
        )
      }
      console.log(`[migrate] users 写入 ${rows.length} 条（密码已哈希化）`)
      continue
    }

    for (const row of rows) {
      const id = idType === 'text' ? String(row.id) : Number(row.id)
      const payload = JSON.stringify(row)
      await client.query(
        `INSERT INTO ${table} (id, data) VALUES ($1,$2)
         ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
        [id, payload],
      )
    }
    console.log(`[migrate] ${table} 写入 ${rows.length} 条`)
  }

  console.log('[migrate] 完成')
}

run()
  .catch((err) => {
    console.error('[migrate] 失败:', err.message)
    process.exitCode = 1
  })
  .finally(() => client.end())
