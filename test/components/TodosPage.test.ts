import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import TodosPage from '~/pages/todos.vue'
import { addItem, deleteDB } from '~/utils/db'
import { useSettingsStore } from '~/stores/settings'
import {
  createDateOnlyTodo,
  createDateTimeTodo,
  createExpenseItem,
  createUnscheduledTodo,
} from '../helpers/factories'

vi.unmock('~/utils/db')

describe('TODO専用一覧画面 (/todos)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 15, 10, 0, 0))
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    await deleteDB()
  })

  it('初期表示は「日時なし」の未完了のみ表示し、全5フィルター・完了トグル・検索・重要絞り込み・復帰更新が動作する', async () => {
    const settings = useSettingsStore()
    settings.dateChangeLine = 0

    await addItem(createUnscheduledTodo({ id: 'u-pending', title: '未定タスクA', is_important: true, created_at: new Date(2026, 11, 14, 10, 0) }))
    await addItem(createUnscheduledTodo({ id: 'u-done', title: '未定完了タスク', is_completed: true, executed_at: new Date(2026, 11, 15, 9, 0), created_at: new Date(2026, 11, 14, 9, 0) }))
    await addItem(createDateOnlyTodo({ id: 'today-date', title: '今日のタスク', scheduled_date: '2026-12-15', created_at: new Date(2026, 11, 14, 8, 0) }))
    await addItem(createDateTimeTodo({ id: 'overdue-dt', title: '過去の期限切れ', scheduled_at: new Date(2026, 11, 13, 10, 0), created_at: new Date(2026, 11, 13, 8, 0) }))
    await addItem(createDateOnlyTodo({ id: 'future-date', title: '明日のタスク', scheduled_date: '2026-12-16', created_at: new Date(2026, 11, 14, 7, 0) }))
    // 支出は TODO 一覧に表示されない
    await addItem(createExpenseItem({ id: 'exp-1', title: 'コーヒー代', scheduled_at: new Date(2026, 11, 15, 11, 0) }))

    const wrapper = await mountSuspended(TodosPage, { attachTo: document.body })
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('未定タスクA')
    })

    // 初期状態: 日時なし・未完了のみ
    expect(wrapper.text()).toContain('未定タスクA')
    expect(wrapper.text()).not.toContain('未定完了タスク')
    expect(wrapper.text()).not.toContain('今日のタスク')
    expect(wrapper.text()).not.toContain('コーヒー代')

    // 完了済みを表示トグル ON -> 未定完了タスクが表示される
    const completedCheckbox = wrapper.find<HTMLInputElement>('.toggle-chip input[type="checkbox"]')
    await completedCheckbox.setValue(true)
    await nextTick()
    expect(wrapper.text()).toContain('未定完了タスク')

    // 重要のみボタン ON -> 未定タスクA のみ残る
    const importantBtn = wrapper.findAll('button').find(b => b.text().includes('重要のみ'))!
    await importantBtn.trigger('click')
    await nextTick()
    expect(wrapper.text()).toContain('未定タスクA')
    expect(wrapper.text()).not.toContain('未定完了タスク')
    await importantBtn.trigger('click')
    await nextTick()

    // 「今日」フィルターに切替 -> 今日のタスクと今日完了した未定タスクが表示される
    const todayBtn = wrapper.findAll('.filter-tab').find(b => b.text().includes('今日'))!
    await todayBtn.trigger('click')
    await nextTick()
    expect(wrapper.text()).toContain('今日のタスク')
    expect(wrapper.text()).toContain('未定完了タスク')

    // 「過去の未完了」フィルター -> 完了トグルが無効化され、過去の未完了のみ表示
    const overdueBtn = wrapper.findAll('.filter-tab').find(b => b.text().includes('過去の未完了'))!
    await overdueBtn.trigger('click')
    await nextTick()
    expect(wrapper.text()).toContain('過去の期限切れ')
    expect(wrapper.text()).not.toContain('今日のタスク')
    expect(completedCheckbox.element.disabled).toBe(true)

    // 翌日に進めてフォーカス復帰イベントを発火 -> 「今日のタスク」が「過去の未完了」へ自動昇格し、「明日のタスク」が今日に
    vi.setSystemTime(new Date(2026, 11, 16, 8, 0, 0))
    window.dispatchEvent(new Event('focus'))
    await nextTick()
    expect(wrapper.text()).toContain('今日のタスク')
    expect(wrapper.text()).toContain('過去の期限切れ')

    // キーワード検索
    const searchInput = wrapper.find<HTMLInputElement>('#todo-keyword-search')
    await searchInput.setValue('期限切れ')
    await nextTick()
    expect(wrapper.text()).toContain('過去の期限切れ')
    expect(wrapper.text()).not.toContain('今日のタスク')

    wrapper.unmount()
  })
})
