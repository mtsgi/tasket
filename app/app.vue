<script setup lang="ts">
/**
 * アプリケーションのルートコンポーネント
 * 設定（ダークモード、背景画像）を全体に適用します
 * ロック機能を統合し、認証されるまでコンテンツをブロックします
 */
import LockScreen from '~/components/shared/LockScreen.vue'
import TutorialModal from '~/components/shared/TutorialModal.vue'
import PWAInstallBanner from '~/components/shared/PWAInstallBanner.vue'
import DBBlockedBanner from '~/components/shared/DBBlockedBanner.vue'
import DailyStreakModal from '~/components/shared/DailyStreakModal.vue'
import { useStreakStore } from '~/stores/streak'
import { addDays, getEffectiveDateForTime, getStartOfEffectiveDay } from '~/utils/dateHelpers'
import { isNativeApp } from '~/utils/healthConnect'

const settingsStore = useSettingsStore()
const lockStore = useLockStore()
const tutorialStore = useTutorialStore()
const streakStore = useStreakStore()
const { setLocale } = useI18n()
const isNative = isNativeApp()
const categoryStore = useExpenseCategoriesStore()
const initialized = ref(false)
let checkInTimer: ReturnType<typeof setTimeout> | undefined

// 日付境界、復帰時、ロック解除時にも判定。非表示・ロック中の利用は数えない。
async function checkDailyActivity() {
  if (!initialized.value) return
  clearTimeout(checkInTimer)
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!initialized.value || document.visibilityState === 'hidden' || (lockStore.isLockConfigured && lockStore.isLocked)) {
      break
    }
    const beforeDate = getEffectiveDateForTime(new Date(), settingsStore.dateChangeLine)
    await streakStore.checkIn()
    if (!initialized.value || streakStore.isAutoCheckInSuspended) {
      break
    }
    const afterDate = getEffectiveDateForTime(new Date(), settingsStore.dateChangeLine)
    if (afterDate === beforeDate) {
      break
    }
  }
  if (!initialized.value) return
  clearTimeout(checkInTimer)
  const now = new Date()
  const date = getEffectiveDateForTime(now, settingsStore.dateChangeLine)
  const next = getStartOfEffectiveDay(addDays(date, 1), settingsStore.dateChangeLine)
  checkInTimer = setTimeout(checkDailyActivity, Math.max(100, next.getTime() - now.getTime() + 100))
}

function handleVisibilityChange() {
  if (document.visibilityState !== 'hidden') {
    lockStore.checkTimeout()
    streakStore.invalidateStaleModal()
    void checkDailyActivity()
  }
}

watch(() => [lockStore.isLocked, lockStore.isLockConfigured, settingsStore.dateChangeLine], () => {
  void checkDailyActivity()
})

// Service Workerの登録（Web/PWAの本番環境のみ、Capacitorネイティブ環境では登録しない）
if (import.meta.client && import.meta.env.PROD && !isNative && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('/sw.js')
    .then((registration) => {
      console.log('Service Worker registered:', registration.scope)

      // 更新チェック
      registration.addEventListener('updatefound', () => {
        const newWorker = registration.installing
        if (newWorker) {
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              // 新しいService Workerが利用可能
              console.log('New Service Worker available')
            }
          })
        }
      })
    })
    .catch((error) => {
      console.error('Service Worker registration failed:', error)
    })
}

// 初期化時に設定を読み込む
onMounted(async () => {
  void categoryStore.fetchCategories().catch(error => console.error('支出カテゴリの読み込みに失敗しました:', error))
  await settingsStore.loadSettings()
  await lockStore.loadSettings()
  await tutorialStore.loadTutorialState()

  // 言語設定を適用
  if (settingsStore.language) {
    await setLocale(settingsStore.language)
  }

  // 初回起動チェック（チュートリアル自動表示）
  await tutorialStore.checkFirstLaunch()
  initialized.value = true
  document.addEventListener('visibilitychange', handleVisibilityChange)
  window.addEventListener('focus', handleVisibilityChange)
  await checkDailyActivity()
})

// クリーンアップ: Object URLを解放
onUnmounted(() => {
  initialized.value = false
  clearTimeout(checkInTimer)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  window.removeEventListener('focus', handleVisibilityChange)
  if (settingsStore.backgroundImageUrl && settingsStore.backgroundImage instanceof File) {
    URL.revokeObjectURL(settingsStore.backgroundImageUrl)
  }
})

// 背景画像のスタイルを算出
const backgroundStyle = computed(() => {
  const bgDisplay = settingsStore.backgroundImageDisplay
  if (bgDisplay === 'none') {
    return {}
  }
  return {
    backgroundImage: `url(${bgDisplay})`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    backgroundAttachment: 'fixed',
  }
})

// ロック画面を表示するかどうか
const showLockScreen = computed(() => {
  return lockStore.isLockConfigured && lockStore.isLocked
})

// 表示待機中（チュートリアル・ロック中など）に日付変更線をまたいだ場合、古い日付のモーダルを破棄して再判定する
watch(
  () => [initialized.value, showLockScreen.value, tutorialStore.hasSeenTutorial, tutorialStore.isActive, settingsStore.dateChangeLine],
  () => {
    if (!initialized.value) return
    if (streakStore.invalidateStaleModal()) {
      void checkDailyActivity()
    }
  },
  { flush: 'sync' },
)

// デイリーチェックインモーダルを表示するかどうか（現在実効日付と一致する場合のみ表示）
const showDailyStreakModal = computed(() => {
  if (!initialized.value || showLockScreen.value || !tutorialStore.hasSeenTutorial || tutorialStore.isActive || !streakStore.showDailyModal) {
    return false
  }
  const currentEffectiveDate = getEffectiveDateForTime(new Date(), settingsStore.dateChangeLine)
  return streakStore.modalDate === currentEffectiveDate && streakStore.modalDate === streakStore.today
})
</script>

<template>
  <div
    class="page"
    :class="{ 'dark-mode': settingsStore.darkMode }"
    :style="backgroundStyle"
  >
    <!-- PWAインストールバナー（ネイティブアプリ版では非表示） -->
    <PWAInstallBanner v-if="!isNative" />

    <!-- DBアップグレード／削除ブロック警告バナー -->
    <DBBlockedBanner />

    <!-- ロック画面 -->
    <LockScreen v-if="showLockScreen" />

    <!-- メインコンテンツ -->
    <NuxtPage v-show="!showLockScreen" />

    <!-- チュートリアルモーダル -->
    <TutorialModal v-if="!showLockScreen" />
    <DailyStreakModal
      :show="showDailyStreakModal"
    />
  </div>
</template>

<style lang="scss" scoped>
.page {
  transition: background-color 0.3s ease, color 0.3s ease;
}
</style>
