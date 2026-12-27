import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { stripUser } from '@/utils/format'

/** 游客可免费提问次数 */
export const GUEST_QUOTA = 3

export const useUserStore = defineStore(
  'user',
  () => {
    const token = ref('')
    const profile = ref(null)
    /** 游客已使用的提问次数（本地持久化，切换会话或刷新不重置） */
    const guestQuotaUsed = ref(0)
    const isTeacher = computed(() => profile.value?.role === 'teacher')
    const isGuest = computed(() => profile.value?.isGuest === true)
    const guestQuotaLeft = computed(() => Math.max(0, GUEST_QUOTA - guestQuotaUsed.value))

    const setSession = (user) => {
      const safe = stripUser(user)
      profile.value = safe
      token.value = `bm.${safe.id}.${safe.role}.${Date.now()}`
    }

    const setProfile = (user) => {
      profile.value = stripUser(user)
    }

    /** 建立游客会话：学生视角但标记为游客，保留本地已使用的体验次数 */
    const setGuestSession = () => {
      profile.value = {
        id: 'guest',
        username: 'guest',
        name: '游客',
        role: 'student',
        avatar: '',
        progress: { completedCourseIds: [], studyLog: [] },
        points: 0,
        levelExp: 0,
        lastClaimDate: null,
        chatQuota: 0,
        unlockedCaseIds: [],
        inventory: [],
        chatFreeDate: null,
        chatFreeUsed: 0,
        dailyLearningDrawDate: null,
        isGuest: true,
      }
      token.value = `guest.${Date.now()}`
    }

    /** 游客提问：成功一次扣减一次，返回剩余次数 */
    const consumeGuestQuota = () => {
      if (guestQuotaLeft.value <= 0) return guestQuotaLeft.value
      guestQuotaUsed.value += 1
      return guestQuotaLeft.value
    }

    const updateProgress = (progress) => {
      if (!profile.value) return
      profile.value = { ...profile.value, progress }
    }

    /** 同步积分 / 问答额度 / 解锁与道具 */
    const syncPoints = (partial) => {
      if (!profile.value || !partial) return
      profile.value = {
        ...profile.value,
        points: Number(partial.points ?? profile.value.points ?? 0),
        levelExp: Number(
          partial.levelExp ?? profile.value.levelExp ?? partial.points ?? profile.value.points ?? 0,
        ),
        lastClaimDate: partial.lastClaimDate ?? profile.value.lastClaimDate ?? null,
        chatQuota: Number(partial.chatQuota ?? profile.value.chatQuota ?? 0),
        unlockedCaseIds: [...(partial.unlockedCaseIds ?? profile.value.unlockedCaseIds ?? [])],
        inventory: [...(partial.inventory ?? profile.value.inventory ?? [])],
        chatFreeDate: partial.chatFreeDate ?? profile.value.chatFreeDate ?? null,
        chatFreeUsed: Number(partial.chatFreeUsed ?? profile.value.chatFreeUsed ?? 0),
        dailyLearningDrawDate:
          partial.dailyLearningDrawDate ?? profile.value.dailyLearningDrawDate ?? null,
      }
    }

    const clear = () => {
      token.value = ''
      profile.value = null
    }

    return {
      token,
      profile,
      isTeacher,
      isGuest,
      guestQuotaUsed,
      guestQuotaLeft,
      setSession,
      setProfile,
      setGuestSession,
      consumeGuestQuota,
      updateProgress,
      syncPoints,
      clear,
    }
  },
  {
    persist: {
      key: 'bionic-auth',
      storage: localStorage,
      pick: ['token', 'profile', 'guestQuotaUsed'],
    },
  },
)
