import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import TodoScheduleQuickMenu from '~/components/shared/TodoScheduleQuickMenu.vue'
import { addItem, deleteDB, getItemById } from '~/utils/db'
import { useItemsStore } from '~/stores/items'
import {
  createDateOnlyTodo,
  createDateTimeTodo,
  createMealItem,
  createUnscheduledTodo,
} from '../helpers/factories'

vi.unmock('~/utils/db')

describe('TodoScheduleQuickMenu（簡易予定設定メニュー）', () => {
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

  it('日時なし TODO に「今日」「明日」の日付のみ予定をワンタップで設定できる', async () => {
    const todo = createUnscheduledTodo({ id: 'quick-1', title: '買い物' })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(TodoScheduleQuickMenu, {
      props: { show: true, item: todo },
      attachTo: document.body,
    })
    await nextTick()

    const todayBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('今日'))!
    todayBtn.click()

    await vi.waitFor(async () => {
      const updated = await getItemById('quick-1')
      expect(updated?.schedule_mode).toBe('date')
      expect(updated?.scheduled_date).toBe('2026-12-15')
      expect(updated?.scheduled_at).toBeNull()
    })

    wrapper.unmount()
  })

  it('完了済みで executed_at が null の TODO を予定解除すると、自動補完せず明示的な完了日時の確定を要求する', async () => {
    const todo = createDateTimeTodo({
      id: 'done-null-exec',
      title: '完了済みタスク',
      is_completed: true,
      executed_at: null,
      notes: '保持すべきメモ',
    })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(TodoScheduleQuickMenu, {
      props: { show: true, item: todo },
      attachTo: document.body,
    })
    await nextTick()

    // 「予定を解除」を押しても即座には保存されず、完了日時入力ビューに遷移する
    const clearBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('予定を解除'))!
    clearBtn.click()
    await nextTick()

    const beforeConfirm = await getItemById('done-null-exec')
    expect(beforeConfirm?.schedule_mode).toBe('datetime')
    expect(document.body.textContent).toContain('完了済みTODOの予定を解除するには完了日時を指定してください')

    // 完了日時を入力して明示的に確定すると予定解除される
    const dateInput = document.body.querySelector<HTMLInputElement>('input[type="date"]')!
    const timeInput = document.body.querySelector<HTMLInputElement>('input[type="time"]')!
    dateInput.value = '2026-12-14'
    dateInput.dispatchEvent(new Event('input'))
    timeInput.value = '19:45'
    timeInput.dispatchEvent(new Event('input'))
    await nextTick()

    const submitBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('完了日時を確定して予定を解除'))!
    submitBtn.click()

    await vi.waitFor(async () => {
      const updated = await getItemById('done-null-exec')
      expect(updated?.schedule_mode).toBe('none')
      expect(updated?.is_completed).toBe(true)
      expect(updated?.notes).toBe('保持すべきメモ')
      expect(updated?.executed_at?.getFullYear()).toBe(2026)
      expect(updated?.executed_at?.getMonth()).toBe(11)
      expect(updated?.executed_at?.getDate()).toBe(14)
      expect(updated?.executed_at?.getHours()).toBe(19)
      expect(updated?.executed_at?.getMinutes()).toBe(45)
    })

    wrapper.unmount()
  })

  it('未完了 TODO に手動設定された executed_at がある場合は予定解除前に明示確認を要求する', async () => {
    const todo = createDateOnlyTodo({
      id: 'pending-exec-quick',
      title: '手動実行日時あり',
      is_completed: false,
      executed_at: new Date(2026, 11, 14, 12, 0),
    })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(TodoScheduleQuickMenu, {
      props: { show: true, item: todo },
      attachTo: document.body,
    })
    await nextTick()

    const clearBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('予定を解除'))!
    clearBtn.click()
    await nextTick()

    // 確認ステップ表示中、DB はまだ更新されていない
    expect((await getItemById('pending-exec-quick'))?.schedule_mode).toBe('date')
    expect(document.body.textContent).toContain('設定済みの実行日時')

    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('実行日時をクリアして予定を解除'))!
    confirmBtn.click()

    await vi.waitFor(async () => {
      const updated = await getItemById('pending-exec-quick')
      expect(updated?.schedule_mode).toBe('none')
      expect(updated?.executed_at).toBeNull()
    })

    wrapper.unmount()
  })

  it('食事ログ付き TODO では「予定を解除」ボタンを無効化し案内を表示する', async () => {
    const mealTodo = createMealItem({ id: 'meal-quick', scheduled_at: new Date(2026, 11, 15, 12, 0) })
    await addItem(mealTodo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(TodoScheduleQuickMenu, {
      props: { show: true, item: mealTodo },
      attachTo: document.body,
    })
    await nextTick()

    const clearBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('予定を解除')) as HTMLButtonElement
    expect(clearBtn.disabled).toBe(true)
    expect(document.body.textContent).toContain('食事ログ付きTODOは予定を解除できません')

    wrapper.unmount()
  })
})
