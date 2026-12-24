import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { createPinia, setActivePinia } from 'pinia'
import ItemList from '~/components/DailyView/ItemList.vue'
import DailyHeader from '~/components/DailyView/DailyHeader.vue'
import {
  createDateOnlyTodo,
  createDateTimeTodo,
  createExpenseItem,
  createUnscheduledTodo,
} from '../helpers/factories'

describe('日次ビューの3セクション表示とヘッダーTODO導線', () => {
  it('ItemList が「時刻未定のTODO」→「アイテム一覧」→「予定なしで完了したTODO」の順で重複なく表示する', async () => {
    setActivePinia(createPinia())
    const dateOnly = createDateOnlyTodo({ id: 'd-1', title: '時刻未定タスク', scheduled_date: '2026-12-15' })
    const timedTodo = createDateTimeTodo({ id: 'dt-1', title: '10時の打ち合わせ', scheduled_at: new Date(2026, 11, 15, 10, 0) })
    const expense = createExpenseItem({ id: 'exp-1', title: 'ランチ代', scheduled_at: new Date(2026, 11, 15, 12, 0) })
    const completedUnscheduled = createUnscheduledTodo({
      id: 'u-done-1',
      title: '予定なしで片付けたタスク',
      is_completed: true,
      executed_at: new Date(2026, 11, 15, 18, 0),
    })

    const wrapper = await mountSuspended(ItemList, {
      props: {
        dateOnlyTodos: [dateOnly],
        timelineItems: [timedTodo, expense],
        completedUnscheduledTodos: [completedUnscheduled],
      },
    })

    const text = wrapper.text()
    const idxDateOnly = text.indexOf('時刻未定のTODO')
    const idxTimeline = text.indexOf('アイテム一覧')
    const idxCompletedUnscheduled = text.indexOf('予定なしで完了したTODO')

    expect(idxDateOnly).toBeGreaterThanOrEqual(0)
    expect(idxTimeline).toBeGreaterThan(idxDateOnly)
    expect(idxCompletedUnscheduled).toBeGreaterThan(idxTimeline)

    // 各アイテムがちょうど1回だけ表示される（二重表示なし）
    expect(text.split('時刻未定タスク')).toHaveLength(2)
    expect(text.split('10時の打ち合わせ')).toHaveLength(2)
    expect(text.split('ランチ代')).toHaveLength(2)
    expect(text.split('予定なしで片付けたタスク')).toHaveLength(2)

    wrapper.unmount()
  })

  it('DailyHeader が日時なし未完了件数バッジを表示し、0件時はバッジを強調しない', async () => {
    setActivePinia(createPinia())
    const withCount = await mountSuspended(DailyHeader, {
      props: {
        displayDate: '2026年12月15日(火)',
        unscheduledTodoCount: 5,
      },
    })
    expect(withCount.find('.todos-count-badge').exists()).toBe(true)
    expect(withCount.find('.todos-count-badge').text()).toBe('5')
    expect(withCount.find('.todos-count-badge').classes()).toContain('has-items')
    withCount.unmount()

    const zeroCount = await mountSuspended(DailyHeader, {
      props: {
        displayDate: '2026年12月15日(火)',
        unscheduledTodoCount: 0,
      },
    })
    expect(zeroCount.find('.todos-count-badge').exists()).toBe(true)
    expect(zeroCount.find('.todos-count-badge').text()).toBe('0')
    expect(zeroCount.find('.todos-count-badge').classes()).not.toContain('has-items')
    zeroCount.unmount()
  })
})
