import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '@/api/http'
import { ensureGuestSession } from '@/api/auth'
import { fetchUsers } from '@/api/user'
import { fetchFavorites } from '@/api/favorite'
import { useUserStore } from '@/stores/user'
import { useFavoriteStore } from '@/stores/favorite'

export const useAuth = () => {
  const router = useRouter()
  const userStore = useUserStore()
  const favoriteStore = useFavoriteStore()

  const login = async ({ username, password, role, captchaId, captchaAnswer }) => {
    let found
    try {
      const { data } = await http.post('/auth/login', { username, password, captchaId, captchaAnswer }, { silent: true })
      found = data
    } catch (err) {
      if (err?.response?.status === 404) {
        const users = await fetchUsers({ username, password }, { silent: true })
        found = users[0]
      } else {
        throw new Error(err?.response?.data?.message || '账号或密码不正确')
      }
    }
    if (!found) {
      throw new Error('账号或密码不正确')
    }
    if (found.role !== role) {
      throw new Error(found.role === 'teacher' ? '这个账号是教师，请切换到教师入口' : '这个账号是学生，请切换到学生入口')
    }
    favoriteStore.reset()
    userStore.setSession(found)
    try {
      const favorites = await fetchFavorites(found.id, { silent: true })
      favoriteStore.hydrate(favorites)
    } catch (err) {
      ElMessage.warning('收藏未同步')
    }
    ElMessage.success('登录成功')
    return found
  }

  const register = async ({ username, password, role, inviteCode, captchaId, captchaAnswer }) => {
    let data
    try {
      const res = await http.post('/auth/register', { username, password, role, inviteCode, captchaId, captchaAnswer }, { silent: true })
      data = res.data
    } catch (err) {
      throw new Error(err?.response?.data?.message || '注册失败')
    }
    if (!data) throw new Error('注册失败')
    favoriteStore.reset()
    userStore.setSession(data)
    ElMessage.success('注册成功')
    return data
  }

  const guestLogin = async () => {
    favoriteStore.reset()
    // 申请服务端匿名身份：游客会话按身份隔离并带 TTL，游客之间互不可见
    try {
      await ensureGuestSession()
    } catch {
      /* 匿名身份申请失败时降级为纯本地体验，助教问答不可落库 */
    }
    userStore.setGuestSession()
    return userStore.profile
  }

  const logout = async (redirect = '/login') => {
    if (typeof redirect !== 'string' || !redirect) redirect = '/login'
    const uid = userStore.profile?.id
    userStore.clear()
    favoriteStore.reset()
    // 下次登录可再次弹出首页欢迎
    try {
      if (uid) sessionStorage.removeItem(`bio-welcome-shown.${uid}`)
    } catch {
      /* ignore */
    }
    await router.push(redirect)
  }

  return {
    login,
    register,
    guestLogin,
    logout,
    token: computed(() => userStore.token),
    profile: computed(() => userStore.profile),
    isTeacher: computed(() => userStore.isTeacher),
    isGuest: computed(() => userStore.isGuest),
    guestQuotaLeft: computed(() => userStore.guestQuotaLeft),
    guestQuotaUsed: computed(() => userStore.guestQuotaUsed),
    consumeGuestQuota: userStore.consumeGuestQuota,
  }
}
