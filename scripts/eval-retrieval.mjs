/**
 * 阶段五 · 检索离线评测（无新增依赖）
 * 对比关键词基线（空白/标点分词 + OR 命中数）与字符 bigram 余弦，
 * 输出 Recall@3 / MRR@3 与逐条明细，供“是否需要服务端 embedding”决策参考。
 *
 * 运行：npm run eval:retrieval
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DB_PATH = resolve(ROOT, 'mock/db.json')

/** 人工标注查询集：自然语言 + 关键词混合，覆盖 8 个案例 */
const QUERIES = [
  { query: '壁虎脚掌为什么能粘在墙上', expected: [1] },
  { query: '蜂窝六边形孔洞如何实现轻量化', expected: [2] },
  { query: '鲨鱼皮表面沟槽减小水阻', expected: [3] },
  { query: '鸟骨中空结构轻又硬', expected: [4] },
  { query: '蝙蝠回声定位黑暗导航', expected: [5] },
  { query: '荷叶超疏水自清洁', expected: [6] },
  { query: '翠鸟喙高速入水减噪', expected: [7] },
  { query: '蛇形机器人狭窄空间', expected: [8] },
  { query: '爬壁机器人 刚毛 黏附', expected: [1] },
  { query: '夹层板 比刚度 航空航天', expected: [2] },
  { query: '表面织构 湍流 减阻', expected: [3] },
  { query: '点阵 屈曲 增材制造', expected: [4] },
  { query: '声呐 感知 避障', expected: [5] },
  { query: '接触角 自清洁 涂层', expected: [6] },
  { query: '跨介质 减阻 降噪', expected: [7] },
  { query: '冗余驱动 非结构化环境 运动', expected: [8] },
]

const TOP_K = 3

const loadCases = () => {
  const raw = JSON.parse(readFileSync(DB_PATH, 'utf8'))
  const cases = Array.isArray(raw?.cases) ? raw.cases : []
  if (!cases.length) throw new Error('mock/db.json 中未找到 cases')
  return cases
}

const paramText = (item) =>
  (Array.isArray(item?.params) ? item.params : [])
    .map((param) => (typeof param === 'string' ? param : Object.values(param || {}).join(' ')))
    .join(' ')

const caseText = (item) =>
  [
    item?.title,
    item?.bioPrototype,
    item?.principle,
    item?.structure,
    ...(Array.isArray(item?.applications) ? item.applications : []),
    ...(Array.isArray(item?.tags) ? item.tags : []),
    paramText(item),
  ]
    .filter(Boolean)
    .join(' ')

const normalize = (text) => String(text || '').toLowerCase()

const tokenize = (query) =>
  normalize(query)
    .split(/[\s,，、;；:：?？!！.。/\\|()（）[\]【】"-]+/)
    .map((token) => token.trim())
    .filter(Boolean)

/** 基线：关键词分词 OR 命中，按命中数排序 */
const keywordRank = (query, cases) => {
  const tokens = tokenize(query)
  return cases
    .map((item) => {
      const haystack = normalize(caseText(item))
      const hits = tokens.reduce((count, token) => (haystack.includes(token) ? count + 1 : count), 0)
      return { id: item.id, score: hits }
    })
    .sort((a, b) => b.score - a.score || a.id - b.id)
}

const bigrams = (text) => {
  const clean = normalize(text).replace(/[\s，。、；：？！,.;:?!（）()\[\]【】\-_/\\]/g, '')
  const map = new Map()
  for (let index = 0; index < clean.length - 1; index += 1) {
    const gram = clean.slice(index, index + 2)
    map.set(gram, (map.get(gram) || 0) + 1)
  }
  return map
}

const cosine = (a, b) => {
  let dot = 0
  let normA = 0
  let normB = 0
  a.forEach((value, gram) => {
    normA += value * value
    if (b.has(gram)) dot += value * (b.get(gram) || 0)
  })
  b.forEach((value) => {
    normB += value * value
  })
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  return denom ? dot / denom : 0
}

const ngramRank = (query, cases) => {
  const queryVector = bigrams(query)
  return cases
    .map((item) => ({
      id: item.id,
      score: cosine(queryVector, bigrams(caseText(item))),
    }))
    .sort((a, b) => b.score - a.score || a.id - b.id)
}

const evaluate = (ranked, expected) => {
  const top = ranked.slice(0, TOP_K).map((item) => item.id)
  const hitIndex = top.findIndex((id) => expected.includes(id))
  return {
    top,
    recall: hitIndex >= 0 ? 1 : 0,
    mrr: hitIndex >= 0 ? 1 / (hitIndex + 1) : 0,
  }
}

const summarize = (label, rows) => {
  const recall = rows.reduce((sum, row) => sum + row.recall, 0) / rows.length
  const mrr = rows.reduce((sum, row) => sum + row.mrr, 0) / rows.length
  return { label, recall, mrr }
}

const toFixed = (value) => Number(value.toFixed(3))

const main = () => {
  const cases = loadCases()
  const rows = QUERIES.map(({ query, expected }) => {
    const keyword = evaluate(keywordRank(query, cases), expected)
    const ngram = evaluate(ngramRank(query, cases), expected)
    return {
      查询: query,
      期望: expected.join('/'),
      关键词Top3: keyword.top.join('/'),
      关键词Recall: keyword.recall,
      'n-gram Top3': ngram.top.join('/'),
      'n-gram Recall': ngram.recall,
      'n-gram MRR': toFixed(ngram.mrr),
    }
  })

  console.log(`\n检索评测：${QUERIES.length} 条查询 / ${cases.length} 个案例 / Top-${TOP_K}\n`)
  console.table(rows)

  const keywordSummary = summarize(
    '关键词基线',
    QUERIES.map(({ query, expected }) => evaluate(keywordRank(query, cases), expected)),
  )
  const ngramSummary = summarize(
    '字符 bigram 余弦',
    QUERIES.map(({ query, expected }) => evaluate(ngramRank(query, cases), expected)),
  )

  console.table([
    {
      方法: keywordSummary.label,
      'Recall@3': toFixed(keywordSummary.recall),
      'MRR@3': toFixed(keywordSummary.mrr),
    },
    {
      方法: ngramSummary.label,
      'Recall@3': toFixed(ngramSummary.recall),
      'MRR@3': toFixed(ngramSummary.mrr),
    },
  ])

  const lift = ngramSummary.recall - keywordSummary.recall
  if (ngramSummary.recall >= 0.8 && lift > 0) {
    console.log('结论：字符 n-gram 已能满足当前小规模案例检索，维持前端零模型；服务端 embedding 作为后续可选增强。')
  } else {
    console.log('结论：字符 n-gram 仍不足以覆盖语义查询，建议后续接入服务端 embedding；不引入端侧 Transformers.js。')
  }
  console.log('')
}

try {
  main()
} catch (error) {
  console.error('[eval:retrieval]', error?.message || error)
  process.exitCode = 1
}
