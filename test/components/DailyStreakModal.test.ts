/**
 * DailyStreakModal および App.vue の日付境界待機モーダル制御のコンポーネントテスト
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import DailyStreakModal from '~/components/shared/DailyStreakModal.vue'
import App from '~/app.vue'
import { useStreakStore } from '~/stores/streak'
import { useSettingsStore } from '~/stores/settings'
import { useTutorialStore } from '~/stores/tutorial'
import { recordDailyActivity } from '~/utils/db'

function buildActivities(dates: string[]) {
  return dates.map(date => ({
    date,
    firstOpenedAt: new Date(`${date}T08:30:00`),
    dateChangeLine: 0,
  }))
}

describe('DailyStreakModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    const streakStore = useStreakStore()
    streakStore.$reset()
    const settingsStore = useSettingsStore()
    settingsStore.$reset()
  })

  it('初回ストリークの自己ベスト継続中は自己ベスト更新バッジのみ表示し特別演出を行わない', async () => {
    const streakStore = useStreakStore()
    streakStore.now = new Date(2026, 9, 4, 9, 0)
    streakStore.dailyActivities = buildActivities(['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04'])
    streakStore.openDailyModal('auto', '2026-10-04')

    const wrapper = await mountSuspended(DailyStreakModal, {
      props: { show: true },
      global: {
        stubs: {
          Teleport: true,
          Icon: true,
        },
      },
    })

    expect(wrapper.find('[data-testid="checkin-stamp"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="new-record-badge"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="special-celebration"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('4日連続！')
    expect(wrapper.text()).toContain('次の目標: 7日連続')
    expect(wrapper.text()).toContain('あと3日')

    wrapper.unmount()
  })

  it('マイルストーン達成日（7日）は祝福演出と正確な次目標（14日・50%）を併記する', async () => {
    const streakStore = useStreakStore()
    streakStore.now = new Date(2026, 9, 7, 9, 0)
    streakStore.dailyActivities = buildActivities([
      '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04',
      '2026-10-05', '2026-10-06', '2026-10-07',
    ])
    streakStore.openDailyModal('auto', '2026-10-07')

    const wrapper = await mountSuspended(DailyStreakModal, {
      props: { show: true },
      global: {
        stubs: {
          Teleport: true,
          Icon: true,
        },
      },
    })

    expect(wrapper.find('[data-testid="milestone-badge"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="special-celebration"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('1週間達成！')
    expect(wrapper.text()).toContain('次の目標: 14日連続')
    expect(wrapper.text()).toContain('あと7日')
    expect(wrapper.text()).toContain('50%')

    wrapper.unmount()
  })

  it('過去の別ストリークを突破した日は特別演出を表示する', async () => {
    const streakStore = useStreakStore()
    streakStore.now = new Date(2026, 9, 4, 9, 0)
    streakStore.dailyActivities = buildActivities([
      '2026-09-01', '2026-09-02', // 過去最長2日
      '2026-10-02', '2026-10-03', '2026-10-04', // 3日で突破
    ])
    streakStore.openDailyModal('auto', '2026-10-04')

    const wrapper = await mountSuspended(DailyStreakModal, {
      props: { show: true },
      global: {
        stubs: {
          Teleport: true,
          Icon: true,
        },
      },
    })

    expect(wrapper.find('[data-testid="surpassed-record-badge"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="special-celebration"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('過去最長を更新！')

    wrapper.unmount()
  })

  it('途切れからの再開時は過去最長・累計を保持した前向きな案内を表示し、Escapeキーで即座に閉じられる', async () => {
    const streakStore = useStreakStore()
    streakStore.now = new Date(2026, 9, 10, 9, 0)
    streakStore.dailyActivities = buildActivities(['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-10'])
    streakStore.openDailyModal('replay', '2026-10-10')

    const wrapper = await mountSuspended(DailyStreakModal, {
      props: { show: true },
      global: {
        stubs: {
          Teleport: true,
          Icon: true,
        },
      },
    })

    expect(wrapper.find('[data-testid="restart-badge"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="special-celebration"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('おかえりなさい！')
    expect(wrapper.text()).toContain('3日')
    expect(wrapper.text()).toContain('4日')

    // Escapeキーで演出完了を待たずに即座に閉じられ、DB書込は発生しない
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(streakStore.showDailyModal).toBe(false)
    expect(recordDailyActivity).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('スタンプ帳を見るボタンで展開リクエストを発行しモーダルを閉じる', async () => {
    const streakStore = useStreakStore()
    streakStore.now = new Date(2026, 9, 10, 9, 0)
    streakStore.dailyActivities = buildActivities(['2026-10-10'])
    streakStore.openDailyModal('replay', '2026-10-10')

    const wrapper = await mountSuspended(DailyStreakModal, {
      props: { show: true },
      global: {
        stubs: {
          Teleport: true,
          Icon: true,
        },
      },
    })

    await wrapper.find('[data-testid="open-stamp-calendar-btn"]').trigger('click')
    await flushPromises()

    expect(streakStore.pendingOpenCalendarSeq).toBe(1)
    expect(streakStore.pendingOpenCalendarYearMonth).toBe('2026-10')
    expect(streakStore.showDailyModal).toBe(false)

    wrapper.unmount()
  })

  it('チュートリアル表示待機中に日付変更線をまたいだ場合、古い日付のモーダルを誤表示しない', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 9, 7, 3, 59, 0))
      const settingsStore = useSettingsStore()
      settingsStore.dateChangeLine = 4
      const tutorialStore = useTutorialStore()
      tutorialStore.hasSeenTutorial = false
      tutorialStore.isActive = true

      vi.mocked(recordDailyActivity)
        .mockResolvedValueOnce(true) // 03:59 (2026-10-06) で初回チェックイン
        .mockResolvedValueOnce(false) // 04:01 (2026-10-07) は既に記録済み想定

      const wrapper = await mountSuspended(App, {
        global: {
          stubs: {
            PWAInstallBanner: true,
            DBBlockedBanner: true,
            LockScreen: true,
            NuxtPage: true,
            TutorialModal: true,
            DailyStreakModal: {
              props: ['show'],
              template: '<div data-testid="daily-streak-modal" :data-show="String(show)" />',
            },
          },
        },
      })

      await flushPromises()
      const streakStore = useStreakStore()
      expect(streakStore.modalDate).toBe('2026-10-06')
      expect(wrapper.find('[data-testid="daily-streak-modal"]').attributes('data-show')).toBe('false')

      // タイマー発火前にシステム時刻だけ04:01（2026-10-07）へ跨いだ状態でチュートリアルを終了
      vi.setSystemTime(new Date(2026, 9, 7, 4, 1, 0))
      tutorialStore.hasSeenTutorial = true
      tutorialStore.isActive = false
      await nextTick()

      // 古い日付（2026-10-06）のモーダルは一瞬たりとも表示されず即座に破棄される
      expect(wrapper.find('[data-testid="daily-streak-modal"]').attributes('data-show')).toBe('false')
      await flushPromises()
      expect(streakStore.showDailyModal).toBe(false)

      wrapper.unmount()
    }
    finally {
      vi.useRealTimers()
    }
  })
})
