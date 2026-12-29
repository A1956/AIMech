import http from '@/api/http'

/**
 * 游客匿名会话：向服务端申请随机匿名身份（HttpOnly Cookie）。
 * 服务端已存在游客身份时复用同一身份，避免刷新页面即更换身份导致问答丢失。
 * @returns {Promise<{ id: string, role: string, isGuest: boolean, reused: boolean }>}
 */
export const ensureGuestSession = async () => {
  const response = await http.post('/auth/guest', {}, { silent: true })
  return response.data
}
