import assert from 'node:assert/strict'
import test from 'node:test'
import { designAdviceSchema, isValidDesignRequest } from './ai-structure.mjs'

const validBody = () => ({
  constraints: { load: 80, stroke: 60, weightLimit: 3, environment: 'dry', precision: 'normal' },
  schemes: [
    { caseId: 2, title: '蜂巢夹层板', focus: '比刚度', score: 92 },
    { caseId: 4, title: '鸟类骨骼', focus: '轻量化', score: 78 },
  ],
})

test('designAdviceSchema 接受合法结构化建议', () => {
  const object = {
    summary: '在给定约束下优先考虑蜂窝拓扑夹层结构。',
    items: [
      { type: 'insight', title: '拓扑减重', text: '六边形孔洞在同等质量下提供更高比刚度。' },
      { type: 'case', title: '关联案例', text: '可参考蜂巢夹层板的参数表。', caseId: 2 },
    ],
  }
  const parsed = designAdviceSchema.parse(object)
  assert.equal(parsed.items.length, 2)
  assert.equal(parsed.items[1].caseId, 2)
})

test('designAdviceSchema 拒绝未知 type 与超长文本', () => {
  assert.equal(
    designAdviceSchema.safeParse({
      summary: '摘要',
      items: [{ type: 'unknown', title: '标题', text: '正文' }],
    }).success,
    false,
  )
  assert.equal(
    designAdviceSchema.safeParse({
      summary: '摘要',
      items: [{ type: 'insight', title: '标题', text: '字'.repeat(241) }],
    }).success,
    false,
  )
})

test('designAdviceSchema 拒绝空条目与超出 6 条', () => {
  const item = { type: 'insight', title: '标题', text: '正文' }
  assert.equal(designAdviceSchema.safeParse({ summary: '摘要', items: [] }).success, false)
  assert.equal(
    designAdviceSchema.safeParse({ summary: '摘要', items: Array.from({ length: 7 }, () => item) })
      .success,
    false,
  )
})

test('isValidDesignRequest 接受合法请求', () => {
  assert.equal(isValidDesignRequest(validBody()), true)
})

test('isValidDesignRequest 拒绝越界数值与缺失约束', () => {
  const tooHeavy = validBody()
  tooHeavy.constraints.weightLimit = 0
  assert.equal(isValidDesignRequest(tooHeavy), false)

  const missing = validBody()
  delete missing.constraints
  assert.equal(isValidDesignRequest(missing), false)

  const longEnv = validBody()
  longEnv.constraints.environment = 'x'.repeat(21)
  assert.equal(isValidDesignRequest(longEnv), false)
})

test('isValidDesignRequest 校验方案条数与字段', () => {
  const empty = { ...validBody(), schemes: [] }
  assert.equal(isValidDesignRequest(empty), false)

  const tooMany = {
    ...validBody(),
    schemes: Array.from({ length: 6 }, (_, index) => ({
      caseId: index + 1,
      title: '方案',
      focus: '关注',
      score: 80,
    })),
  }
  assert.equal(isValidDesignRequest(tooMany), false)

  const badId = validBody()
  badId.schemes[0].caseId = 1.5
  assert.equal(isValidDesignRequest(badId), false)
})
