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

  it('クイック操作の削除確認中に別タブで実績日時が変更された場合、削除せず最新の実行日時で再確認を要求する', async () => {
    const { updateItem } = await import('~/utils/db')
    const firstExec = new Date(2026, 11, 14, 12, 0, 10, 111)
    const secondExec = new Date(2026, 11, 14, 16, 30, 20, 222)
    const todo = createDateOnlyTodo({
      id: 'quick-stale-confirm',
      title: 'クイック競合確認',
      is_completed: false,
      executed_at: firstExec,
    })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(TodoScheduleQuickMenu, {
      props: { show: true, item: todo },
      attachTo: document.body,
    })
    await nextTick()

    // 予定解除を押して firstExec の確認画面を表示
    const clearBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('予定を解除'))!
    clearBtn.click()
    await nextTick()

    // 確認中に別タブで実績日時が secondExec に変更された
    await updateItem('quick-stale-confirm', { executed_at: secondExec })

    // 承認してもスナップショット不一致でクリアされず、新しい実行日時で再確認を促す
    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('実行日時をクリアして予定を解除'))!
    confirmBtn.click()

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('他のタブで実行日時が変更されたため')
      expect(document.body.textContent).toContain('16:30')
    })
    const stillScheduled = await getItemById('quick-stale-confirm')
    expect(stillScheduled?.schedule_mode).toBe('date')
    expect(stillScheduled?.executed_at?.getTime()).toBe(secondExec.getTime())

    // 更新された確認対象（secondExec）を改めて承認するとクリアされる
    const confirmAgainBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('実行日時をクリアして予定を解除'))!
    confirmAgainBtn.click()

    await vi.waitFor(async () => {
      const cleared = await getItemById('quick-stale-confirm')
      expect(cleared?.schedule_mode).toBe('none')
      expect(cleared?.executed_at).toBeNull()
    })

    wrapper.unmount()
  })

  it('クイック操作の削除確認中に別タブで完了状態へ変更された場合、状態競合として中断し実行日時を保護する', async () => {
    const { updateItem } = await import('~/utils/db')
    const execAt = new Date(2026, 11, 14, 12, 0, 5, 333)
    const todo = createDateOnlyTodo({
      id: 'quick-flip-completed',
      title: '完了競合タスク',
      is_completed: false,
      executed_at: execAt,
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

    // 別タブで完了状態に変更
    await updateItem('quick-flip-completed', { is_completed: true })

    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('実行日時をクリアして予定を解除'))!
    confirmBtn.click()

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('他のタブでアイテムの状態が変更されました')
    })
    const protectedItem = await getItemById('quick-flip-completed')
    expect(protectedItem?.schedule_mode).toBe('date')
    expect(protectedItem?.is_completed).toBe(true)
    expect(protectedItem?.executed_at?.getTime()).toBe(execAt.getTime())

    wrapper.unmount()
  })

  it('クイック操作の実行直前に別タブで食事ログが並行追加された場合、予定解除を拒否して食事ログを保護する', async () => {
    const { updateItem } = await import('~/utils/db')
    const todo = createDateOnlyTodo({
      id: 'quick-concurrent-meal',
      title: '並行食事タスク',
      scheduled_date: '2026-12-15',
    })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(TodoScheduleQuickMenu, {
      props: { show: true, item: todo },
      attachTo: document.body,
    })
    await nextTick()

    // メニュー表示後に別タブで食事ログが追加された
    await updateItem('quick-concurrent-meal', { mealLog: { calories: 720, memo: '夕食' } })

    const clearBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('予定を解除'))!
    clearBtn.click()

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('食事ログ付きTODOは予定を解除できません')
    })
    const stored = await getItemById('quick-concurrent-meal')
    expect(stored?.schedule_mode).toBe('date')
    expect(stored?.mealLog).toEqual({ calories: 720, memo: '夕食' })

    wrapper.unmount()
  })

  it('クイック操作の完了日時確定中に別タブで実績日時が設定された場合、上書きせず再確認を要求し最新の実績日時（秒・ミリ秒含む）を保持する', async () => {
    const { updateItem } = await import('~/utils/db')
    const todo = createDateTimeTodo({
      id: 'quick-completed-at-exec-race',
      title: 'クイック完了日時競合',
      is_completed: true,
      executed_at: null,
    })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(TodoScheduleQuickMenu, {
      props: { show: true, item: todo },
      attachTo: document.body,
    })
    await nextTick()

    // 「予定を解除」→ 完了日時確認パネルへ遷移（確認開始スナップショット: isCompleted=true, executedAtMs=null）
    const clearBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('予定を解除'))!
    clearBtn.click()
    await nextTick()

    const dateInput = document.body.querySelector<HTMLInputElement>('input[type="date"]')!
    const timeInput = document.body.querySelector<HTMLInputElement>('input[type="time"]')!
    dateInput.value = '2026-12-14'
    dateInput.dispatchEvent(new Event('input'))
    timeInput.value = '20:00'
    timeInput.dispatchEvent(new Event('input'))
    await nextTick()

    // 確定直前に別タブが実績日時（秒・ミリ秒あり）を設定
    const concurrentExec = new Date(2026, 11, 14, 15, 30, 45, 678)
    await updateItem('quick-completed-at-exec-race', { executed_at: concurrentExec })

    // 確定を押しても別タブの実績日時を上書きせず再確認を要求してメニューへ戻る
    const submitBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('完了日時を確定して予定を解除'))!
    submitBtn.click()

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('他のタブで実行日時が設定されたため')
    })

    const protectedItem = await getItemById('quick-completed-at-exec-race')
    expect(protectedItem?.schedule_mode).toBe('datetime')
    expect(protectedItem?.executed_at?.getTime()).toBe(concurrentExec.getTime())

    // メニューから改めて「予定を解除」を実行すると、別タブの実績日時を秒・ミリ秒ごと保持して解除される
    const clearAgainBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('予定を解除'))!
    clearAgainBtn.click()

    await vi.waitFor(async () => {
      const updated = await getItemById('quick-completed-at-exec-race')
      expect(updated?.schedule_mode).toBe('none')
      expect(updated?.is_completed).toBe(true)
      expect(updated?.executed_at?.getTime()).toBe(concurrentExec.getTime())
    })

    wrapper.unmount()
  })

  it('クイック操作の完了日時確定中に別タブで未完了へ変更された場合、上書きせず再確認を要求する', async () => {
    const { updateItem } = await import('~/utils/db')
    const todo = createDateOnlyTodo({
      id: 'quick-completed-at-status-race',
      title: 'クイック完了状態競合',
      is_completed: true,
      executed_at: null,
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

    const dateInput = document.body.querySelector<HTMLInputElement>('input[type="date"]')!
    const timeInput = document.body.querySelector<HTMLInputElement>('input[type="time"]')!
    dateInput.value = '2026-12-14'
    dateInput.dispatchEvent(new Event('input'))
    timeInput.value = '21:15'
    timeInput.dispatchEvent(new Event('input'))
    await nextTick()

    // 確定直前に別タブが未完了へ戻した
    await updateItem('quick-completed-at-status-race', { is_completed: false })

    const submitBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('完了日時を確定して予定を解除'))!
    submitBtn.click()

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('他のタブでアイテムの状態が変更されました')
    })

    const protectedItem = await getItemById('quick-completed-at-status-race')
    expect(protectedItem?.schedule_mode).toBe('date')
    expect(protectedItem?.is_completed).toBe(false)
    expect(protectedItem?.executed_at).toBeNull()

    // メニューから改めて「予定を解除」すると未完了・日時なしとして解除される
    const clearAgainBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('予定を解除'))!
    clearAgainBtn.click()

    await vi.waitFor(async () => {
      const updated = await getItemById('quick-completed-at-status-race')
      expect(updated?.schedule_mode).toBe('none')
      expect(updated?.is_completed).toBe(false)
      expect(updated?.executed_at).toBeNull()
    })

    wrapper.unmount()
  })
})
