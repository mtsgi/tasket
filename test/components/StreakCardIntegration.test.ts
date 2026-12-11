/**
 * DailyStreakModal と StreakCard / StreakStampCalendar の連携統合テスト
 * - 日次画面・当月月次画面・過去月月次画面それぞれからのスタンプ帳遷移と競合防止
 * - スタンプ帳とカテゴリ別テーブルの対象月同期・ページ年月変更との同期
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import DailyStreakModal from '~/components/shared/DailyStreakModal.vue'
import StreakCard from '~/components/MonthlyView/StreakCard.vue'
import { useStreakStore } from '~/stores/streak'
import { useSettingsStore } from '~/stores/settings'
import { useHealthDataStore } from '~/stores/healthData'
import { useItemsStore } from '~/stores/items'
import { useRoutinesStore } from '~/stores/routines'
import {
  getAllDailyActivities,
  getAllHealthData,
  getAllItems,
  getAllRoutineLogs,
} from '~/utils/db'
import { createHealthData, createItem } from '../helpers/factories'

function makeActivities(dates: string[]) {
  return dates.map(date => ({
    date,
    firstOpenedAt: new Date(`${date}T08:15:00`),
    dateChangeLine: 0,
  }))
}

describe('DailyStreakModal × StreakCard 連携統合テスト', () => {
  let scrollIntoViewSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.clearAllMocks()
    scrollIntoViewSpy = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoViewSpy

    useStreakStore().$reset()
    useSettingsStore().$reset()
    useHealthDataStore().$reset()
    useItemsStore().$reset()
    useRoutinesStore().$reset()

    vi.mocked(getAllDailyActivities).mockResolvedValue([])
    vi.mocked(getAllHealthData).mockResolvedValue([])
    vi.mocked(getAllItems).mockResolvedValue([])
    vi.mocked(getAllRoutineLogs).mockResolvedValue([])
  })

  it('日次画面からスタンプ帳へ遷移したとき、遷移先の当月 StreakCard が展開・スクロールする', async () => {
    const activities = makeActivities(['2026-12-09', '2026-12-10'])
    vi.mocked(getAllDailyActivities).mockResolvedValue(activities)

    const router = useRouter()
    const pushSpy = vi.spyOn(router, 'push').mockResolvedValue(undefined)

    const streakStore = useStreakStore()
    streakStore.now = new Date(2026, 11, 10, 9, 0)
    streakStore.dailyActivities = activities
    streakStore.openDailyModal('replay', '2026-12-10')

    // 日次画面上では StreakCard が未マウントの状態でモーダルのみ存在
    const modalWrapper = await mountSuspended(DailyStreakModal, {
      props: { show: true },
      global: { stubs: { Teleport: true, Icon: true } },
    })

    await modalWrapper.find('[data-testid="open-stamp-calendar-btn"]').trigger('click')
    await flushPromises()

    expect(pushSpy).toHaveBeenCalledWith('/month/2026-12')
    expect(streakStore.showDailyModal).toBe(false)
    expect(streakStore.pendingOpenCalendarSeq).toBe(1)
    expect(streakStore.pendingOpenCalendarYearMonth).toBe('2026-12')

    // 遷移先の /month/2026-12 で StreakCard がマウントされる
    const cardWrapper = await mountSuspended(StreakCard, {
      props: { yearMonth: '2026-12' },
      global: { stubs: { Icon: true } },
    })
    await flushPromises()
    await nextTick()

    expect(streakStore.pendingOpenCalendarSeq).toBe(0)
    expect(streakStore.pendingOpenCalendarYearMonth).toBeNull()
    expect(cardWrapper.find('.streak-card__disclosure').attributes('open')).toBeDefined()
    expect(cardWrapper.find('[data-testid="stamp-month-title"]').text()).toContain('2026年12月')
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1)

    modalWrapper.unmount()
    cardWrapper.unmount()
    pushSpy.mockRestore()
  })

  it('当月の月次画面からスタンプ帳へ遷移したとき、当月 StreakCard が即座に展開・当月/利用カテゴリへ戻ってスクロールする', async () => {
    const activities = makeActivities(['2026-11-10', '2026-12-10'])
    vi.mocked(getAllDailyActivities).mockResolvedValue(activities)

    const router = useRouter()
    const pushSpy = vi.spyOn(router, 'push').mockResolvedValue(undefined)

    const streakStore = useStreakStore()
    streakStore.now = new Date(2026, 11, 10, 9, 0)
    streakStore.dailyActivities = activities

    const Host = defineComponent({
      setup() {
        return () => h('div', [
          h(StreakCard, { yearMonth: '2026-12' }),
          h(DailyStreakModal, { show: streakStore.showDailyModal }),
        ])
      },
    })

    const wrapper = await mountSuspended(Host, {
      global: { stubs: { Teleport: true, Icon: true } },
    })
    await flushPromises()

    // あらかじめスタンプ帳を前月・健康カテゴリへ変更してから折りたたむ
    await wrapper.find('[data-testid="stamp-prev-month"]').trigger('click')
    await wrapper.find('[data-category="health"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="stamp-month-title"]').text()).toContain('2026年11月')

    // モーダルを再表示し「スタンプ帳を見る」をクリック
    streakStore.openDailyModal('replay', '2026-12-10')
    await nextTick()
    await wrapper.find('[data-testid="open-stamp-calendar-btn"]').trigger('click')
    await flushPromises()
    await nextTick()

    expect(pushSpy).toHaveBeenCalledWith('/month/2026-12')
    expect(streakStore.pendingOpenCalendarSeq).toBe(0)
    expect(streakStore.pendingOpenCalendarYearMonth).toBeNull()
    expect(wrapper.find('.streak-card__disclosure').attributes('open')).toBeDefined()
    expect(wrapper.find('[data-testid="stamp-month-title"]').text()).toContain('2026年12月')
    expect(wrapper.find('[data-category="usage"]').attributes('aria-selected')).toBe('true')
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    pushSpy.mockRestore()
  })

  it('過去月の月次画面からスタンプ帳へ遷移しても、過去月カードがリクエストを誤消費せず遷移先の当月カードのみが消費・展開・スクロールする', async () => {
    const activities = makeActivities(['2026-11-05', '2026-12-10'])
    vi.mocked(getAllDailyActivities).mockResolvedValue(activities)

    const router = useRouter()
    let resolveNavigation!: () => void
    const pushSpy = vi.spyOn(router, 'push').mockImplementation(() => {
      return new Promise<void>((resolve) => {
        resolveNavigation = resolve
      })
    })

    const streakStore = useStreakStore()
    streakStore.now = new Date(2026, 11, 10, 9, 0)
    streakStore.dailyActivities = activities
    streakStore.openDailyModal('replay', '2026-12-10')

    const currentRouteMonth = ref('2026-11')
    const Host = defineComponent({
      setup() {
        return () => h('div', [
          h(StreakCard, { yearMonth: currentRouteMonth.value }),
          h(DailyStreakModal, { show: streakStore.showDailyModal }),
        ])
      },
    })

    const wrapper = await mountSuspended(Host, {
      global: { stubs: { Teleport: true, Icon: true } },
    })
    await flushPromises()

    // 過去月（2026-11）ページ上でモーダルから「スタンプ帳を見る」をクリック
    await wrapper.find('[data-testid="open-stamp-calendar-btn"]').trigger('click')
    await nextTick()

    // 遷移完了前（yearMonth='2026-11'のまま）のカードはリクエストを消費せず、展開もスクロールもしない
    expect(pushSpy).toHaveBeenCalledWith('/month/2026-12')
    expect(streakStore.pendingOpenCalendarSeq).toBe(1)
    expect(streakStore.pendingOpenCalendarYearMonth).toBe('2026-12')
    expect(wrapper.find('.streak-card__disclosure').attributes('open')).toBeUndefined()
    expect(scrollIntoViewSpy).not.toHaveBeenCalled()

    // 遷移が完了して対象年月が '2026-12' に切り替わると、当月カードがリクエストを消費して自動展開・スクロールする
    currentRouteMonth.value = '2026-12'
    resolveNavigation()
    await flushPromises()
    await nextTick()

    expect(streakStore.pendingOpenCalendarSeq).toBe(0)
    expect(streakStore.pendingOpenCalendarYearMonth).toBeNull()
    expect(wrapper.find('.streak-card__disclosure').attributes('open')).toBeDefined()
    expect(wrapper.find('[data-testid="stamp-month-title"]').text()).toContain('2026年12月')
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    pushSpy.mockRestore()
  })

  it('スタンプ帳の月切替およびページ自体の年月変更でカテゴリ別テーブルの月間記録日数が同期し、連続・最長・累計・マイルストーンは維持される', async () => {
    const activities = makeActivities([
      '2026-11-01', '2026-11-02', '2026-11-03', // 11月: 3日
      '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07',
      '2026-12-08', '2026-12-09', '2026-12-10', // 12月: 7日連続（累計10日）
    ])
    const healthRecords = [
      createHealthData({ date: '2026-11-02', weight: 62.5 }),
      createHealthData({ date: '2026-11-05', weight: 62.4 }), // 11月: 2日
      createHealthData({ date: '2026-12-10', weight: 62.1 }), // 12月: 1日
    ]
    const todoItems = [
      createItem({ type: 'todo', scheduled_at: new Date(2026, 10, 1, 9, 0) }),
      createItem({ type: 'todo', scheduled_at: new Date(2026, 10, 2, 9, 0) }),
      createItem({ type: 'todo', scheduled_at: new Date(2026, 10, 3, 9, 0) }),
      createItem({ type: 'todo', scheduled_at: new Date(2026, 10, 4, 9, 0) }), // 11月: 4日
      createItem({ type: 'todo', scheduled_at: new Date(2026, 11, 9, 9, 0) }),
      createItem({ type: 'todo', scheduled_at: new Date(2026, 11, 10, 9, 0) }), // 12月: 2日
    ]

    vi.mocked(getAllDailyActivities).mockResolvedValue(activities)
    vi.mocked(getAllHealthData).mockResolvedValue(healthRecords)
    vi.mocked(getAllItems).mockResolvedValue(todoItems)

    const streakStore = useStreakStore()
    streakStore.now = new Date(2026, 11, 10, 9, 0)

    const wrapper = await mountSuspended(StreakCard, {
      props: { yearMonth: '2026-12' },
      global: { stubs: { Icon: true } },
    })
    await flushPromises()
    await nextTick()

    const rowMonthText = (category: string) =>
      wrapper.find(`[data-row-category="${category}"] [data-testid="row-month-count"]`).text()

    // 初期状態（2026-12）: スタンプ帳とカテゴリ別テーブルが 12月で一致
    expect(wrapper.find('[data-testid="stamp-month-summary"]').text()).toContain('7 / 31日')
    expect(rowMonthText('usage')).toBe('7日')
    expect(rowMonthText('health')).toBe('1日')
    expect(rowMonthText('todo')).toBe('2日')

    // スタンプ帳内で前月（2026-11）へ切り替えると、カテゴリ別テーブルの「この月」も 11月に追従する
    await wrapper.find('[data-testid="stamp-prev-month"]').trigger('click')
    await nextTick()

    expect(wrapper.find('[data-testid="stamp-month-title"]').text()).toContain('2026年11月')
    expect(wrapper.find('[data-testid="stamp-month-summary"]').text()).toContain('3 / 30日')
    expect(rowMonthText('usage')).toBe('3日')
    expect(rowMonthText('health')).toBe('2日')
    expect(rowMonthText('todo')).toBe('4日')

    // 現在の連続・過去最長・今月の利用・累計利用・マイルストーンは既存ルール（today基準）を維持
    const kpiValues = wrapper.findAll('.streak-card__kpi-value').map(node => node.text())
    expect(kpiValues).toEqual(['7日', '7日', '7日', '10日'])
    expect(wrapper.find('.streak-card__milestone').text()).toContain('次の目標: 14日連続')
    expect(wrapper.find('.streak-card__milestone').text()).toContain('あと7日')

    // 「今月」ボタンで 2026-12 に戻すとカテゴリ別テーブルも 12月へ戻る
    await wrapper.find('[data-testid="stamp-current-month"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="stamp-month-summary"]').text()).toContain('7 / 31日')
    expect(rowMonthText('usage')).toBe('7日')
    expect(rowMonthText('health')).toBe('1日')
    expect(rowMonthText('todo')).toBe('2日')

    // 月次ページ自体の yearMonth プロップ変更時もスタンプ帳・カテゴリ別テーブル双方が同期する
    await wrapper.setProps({ yearMonth: '2026-11' })
    await nextTick()
    expect(wrapper.find('[data-testid="stamp-month-title"]').text()).toContain('2026年11月')
    expect(wrapper.find('[data-testid="stamp-month-summary"]').text()).toContain('3 / 30日')
    expect(rowMonthText('usage')).toBe('3日')
    expect(rowMonthText('health')).toBe('2日')
    expect(rowMonthText('todo')).toBe('4日')

    wrapper.unmount()
  })
})
