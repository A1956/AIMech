import http from '@/api/http'
import { compactParams } from '@/utils/format'

const CASES_CACHE_TTL = 30 * 1000
const listCache = new Map() // key -> { ts, data }
let inflight = new Map() // key -> Promise

/** 使案例列表缓存失效（写操作或下拉刷新后调用） */
export const invalidateCasesCache = () => {
  listCache.clear()
}

export const fetchCases = async (params = {}, options = {}) => {
  const clean = compactParams(params)
  const includeArchived = options.includeArchived === true
  // 缓存 key 纳入 includeArchived，避免后台（含归档）与前台（不含归档）互相污染缓存
  const key = JSON.stringify([
    includeArchived ? 'all' : 'active',
    Object.keys(clean).sort().map((k) => [k, clean[k]]),
  ])
  const now = Date.now()
  const hit = listCache.get(key)
  if (!options.force && hit && now - hit.ts < CASES_CACHE_TTL) return hit.data
  if (inflight.has(key)) return inflight.get(key)

  const req = http
    .get('/cases', { params: clean })
    .then((response) => {
      const rows = Array.isArray(response.data) ? response.data : []
      // 归档案例（如已下线的壁虎）默认不出现在前台列表、相关案例与助教检索中，详情仍可按 id 查阅
      const list = includeArchived ? rows : rows.filter((item) => !item?.archived)
      const total = includeArchived ? Number(response.headers['x-total-count'] || list.length) : list.length
      const data = { list, total }
      listCache.set(key, { ts: Date.now(), data })
      return data
    })
    .finally(() => {
      inflight.delete(key)
    })
  inflight.set(key, req)
  return req
}

export const fetchCase = async (id) => {
  const response = await http.get(`/cases/${id}`)
  return response.data
}

export const createCase = async (payload) => {
  const response = await http.post('/cases', payload)
  invalidateCasesCache()
  return response.data
}

export const updateCase = async (id, payload) => {
  const response = await http.put(`/cases/${id}`, payload)
  invalidateCasesCache()
  return response.data
}

export const patchCase = async (id, payload) => {
  const response = await http.patch(`/cases/${id}`, payload)
  invalidateCasesCache()
  return response.data
}

export const removeCase = async (id) => {
  const response = await http.delete(`/cases/${id}`)
  invalidateCasesCache()
  return response.data
}
