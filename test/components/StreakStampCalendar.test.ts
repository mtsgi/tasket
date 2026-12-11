/**
 * StreakStampCalendar コンポーネントのユニットテスト
 */
import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import StreakStampCalendar from '~/components/MonthlyView/StreakStampCalendar.vue'
import type { DailyActivity } from '~/types/item'
import type { StreakCategoryId } from '~/utils/streak'

function createDatesByCategory(overrides: Partial<Record<StreakCategoryId, string[]>> = {}): Record<StreakCategoryId, string[]> {
  return {
    usage: [],
    overall: [],
    health: [],
    routine: [],
    todo: [],
    expense: [],
    meal: [],
    weight: [],
    sleep: [],
    bloodPressure: [],
    steps: [],
    ...overrides,
  }
}

describe('StreakStampCalendar', () => {
  it('利用済み・未利用・当日・未来日を区別して表示し、日付タップで初回チェックイン時刻と日画面遷移を提供する', async () => {
    const activities = new Map<string, DailyActivity>([
      ['2026-10-07', { date: '2026-10-07', firstOpenedAt: new Date(2026, 9, 7, 8, 15), dateChangeLine: 0 }],
    ])

    const wrapper = await mountSuspended(StreakStampCalendar, {
      props: {
        yearMonth: '2026-10',
        selectedCategory: 'usage',
        datesByCategory: createDatesByCategory({
          usage: ['2026-10-01', '2026-10-07', '2026-10-20'], // 20日は未来日
        }),
        activitiesByDate: activities,
        today: '2026-10-07',
      },
      global: {
        stubs: {
          Icon: true,
        },
      },
    })

    expect(wrapper.findAll('.stamp-calendar__weekday').map(node => node.text()))
      .toEqual(['日', '月', '火', '水', '木', '金', '土'])
    expect(wrapper.find('[data-date="2026-10-01"]').attributes('data-state')).toBe('stamped')
    expect(wrapper.find('[data-date="2026-10-02"]').attributes('data-state')).toBe('missed')
    expect(wrapper.find('[data-date="2026-10-07"]').attributes('data-state')).toBe('today-stamped')
    expect(wrapper.find('[data-date="2026-10-20"]').attributes('data-state')).toBe('future')
    expect(wrapper.find('[data-date="2026-10-20"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="stamp-month-summary"]').text()).toContain('2 / 31日')

    // 当日セルをタップすると詳細バーに初回チェックイン時刻が表示され、この日を見るボタンで selectDay が発火する
    await wrapper.find('[data-date="2026-10-07"]').trigger('click')
    const detail = wrapper.find('[data-testid="stamp-day-detail"]')
    expect(detail.exists()).toBe(true)
    expect(detail.text()).toContain('08:15')

    await wrapper.find('[data-testid="stamp-day-open-btn"]').trigger('click')
    expect(wrapper.emitted('selectDay')).toEqual([['2026-10-07']])

    wrapper.unmount()
  })

  it('表示月を過去月へ切り替えると、対象月の利用日数・達成率・履歴なし表示・詳細選択がすべて整合する', async () => {
    const wrapper = await mountSuspended(StreakStampCalendar, {
      props: {
        yearMonth: '2026-10',
        selectedCategory: 'usage',
        datesByCategory: createDatesByCategory({
          usage: ['2026-09-10', '2026-09-11', '2026-09-12', '2026-10-07'],
        }),
        activitiesByDate: new Map(),
        today: '2026-10-07',
      },
      global: {
        stubs: {
          Icon: true,
        },
      },
    })

    // 10月の日付を選択した状態から前月（9月）へ移動
    await wrapper.find('[data-date="2026-10-07"]').trigger('click')
    expect(wrapper.find('[data-testid="stamp-day-detail"]').exists()).toBe(true)

    await wrapper.find('[data-testid="stamp-prev-month"]').trigger('click')
    await nextTick()

    // 9月の見出し・利用日数(3/30日・10%)へ更新され、前月（10月）の選択詳細バーはクリアされる
    expect(wrapper.find('[data-testid="stamp-month-title"]').text()).toContain('2026年9月')
    expect(wrapper.find('[data-testid="stamp-month-summary"]').text()).toContain('3 / 30日')
    expect(wrapper.find('[data-testid="stamp-month-summary"]').text()).toContain('10%')
    expect(wrapper.find('[data-testid="stamp-day-detail"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="stamp-current-month"]').exists()).toBe(true)

    // さらに前月（8月・履歴0件）へ移動すると空状態案内が表示される
    await wrapper.find('[data-testid="stamp-prev-month"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="stamp-month-summary"]').text()).toContain('0 / 31日')
    expect(wrapper.find('[data-testid="stamp-empty-note"]').exists()).toBe(true)

    // 「今月」ボタンで 2026年10月 へ戻る
    await wrapper.find('[data-testid="stamp-current-month"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="stamp-month-title"]').text()).toContain('2026年10月')
    expect(wrapper.find('[data-testid="stamp-month-summary"]').text()).toContain('1 / 31日')
    expect(wrapper.emitted('update:yearMonth')).toEqual([['2026-09'], ['2026-08'], ['2026-10']])

    wrapper.unmount()
  })

  it('カテゴリ切替ピルで他カテゴリへ切り替えられ、記録状況と文言が切り替わる', async () => {
    const wrapper = await mountSuspended(StreakStampCalendar, {
      props: {
        yearMonth: '2026-10',
        selectedCategory: 'usage',
        datesByCategory: createDatesByCategory({
          usage: ['2026-10-07'],
          health: ['2026-10-05', '2026-10-06'],
        }),
        activitiesByDate: new Map(),
        today: '2026-10-07',
      },
      global: {
        stubs: {
          Icon: true,
        },
      },
    })

    await wrapper.find('[data-category="health"]').trigger('click')
    expect(wrapper.emitted('update:selectedCategory')).toEqual([['health']])

    await wrapper.setProps({ selectedCategory: 'health' })
    await nextTick()

    expect(wrapper.find('[data-date="2026-10-05"]').attributes('data-state')).toBe('stamped')
    expect(wrapper.find('[data-date="2026-10-07"]').attributes('data-state')).toBe('today-pending')
    expect(wrapper.find('[data-testid="stamp-month-summary"]').text()).toContain('2 / 31日')

    wrapper.unmount()
  })
})
