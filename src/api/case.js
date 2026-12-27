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
  const key = JSON.stringify(Object.keys(clean).sort().map((k) => [k, clean[k]]))
  const now = Date.now()
  const hit = listCache.get(key)
  if (!options.force && hit && now - hit.ts < CASES_CACHE_TTL) return hit.data
  if (inflight.has(key)) return inflight.get(key)

  const req = http
    .get('/cases', { params: clean })
    .then((response) => {
      const total = Number(response.headers['x-total-count'] || response.data.length)
      const data = { list: response.data, total }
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
