/**
 * 日付変更線越えおよび PWA / Android バックグラウンド復帰に追従する実効日付コンポーザブル
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useSettingsStore } from '~/stores/settings'
import { addDays, formatDate, getEffectiveDateForTime, getStartOfEffectiveDay } from '~/utils/dateHelpers'

export interface UseEffectiveTodayOptions {
  /** 画面復帰・日付変更線越え時に追加実行するコールバック（最新データの再取得など） */
  onRefresh?: () => void
}

export function useEffectiveToday(options: UseEffectiveTodayOptions = {}) {
  const settingsStore = useSettingsStore()
  const now = ref(new Date())
  let boundaryTimer: ReturnType<typeof setTimeout> | undefined

  const effectiveToday = computed(() =>
    getEffectiveDateForTime(now.value, settingsStore.dateChangeLine),
  )

  const effectiveTomorrow = computed(() =>
    formatDate(addDays(effectiveToday.value, 1)),
  )

  function clearBoundaryTimer() {
    if (boundaryTimer !== undefined) {
      clearTimeout(boundaryTimer)
      boundaryTimer = undefined
    }
  }

  function scheduleNextBoundary() {
    clearBoundaryTimer()
    const currentNow = new Date()
    const currentEffective = getEffectiveDateForTime(currentNow, settingsStore.dateChangeLine)
    const nextStart = getStartOfEffectiveDay(addDays(currentEffective, 1), settingsStore.dateChangeLine)
    const delayMs = Math.max(100, nextStart.getTime() - currentNow.getTime() + 100)
    boundaryTimer = setTimeout(() => {
      refreshNow(true)
    }, delayMs)
  }

  function refreshNow(notify = false) {
    const previousDate = effectiveToday.value
    now.value = new Date()
    scheduleNextBoundary()
    if (notify || effectiveToday.value !== previousDate) {
      options.onRefresh?.()
    }
  }

  function handleVisibilityChange() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    refreshNow(true)
  }

  function handleResume() {
    refreshNow(true)
  }

  const stopWatch = watch(
    () => settingsStore.dateChangeLine,
    () => {
      now.value = new Date()
      scheduleNextBoundary()
    },
  )

  onMounted(() => {
    now.value = new Date()
    scheduleNextBoundary()
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
      // Android Capacitor WebView のバックグラウンド復帰イベント
      document.addEventListener('resume', handleResume)
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleResume)
      window.addEventListener('pageshow', handleResume)
    }
  })

  onUnmounted(() => {
    clearBoundaryTimer()
    stopWatch()
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      document.removeEventListener('resume', handleResume)
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', handleResume)
      window.removeEventListener('pageshow', handleResume)
    }
  })

  return {
    now,
    effectiveToday,
    effectiveTomorrow,
    refreshNow,
  }
}
