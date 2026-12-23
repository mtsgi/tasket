import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import ItemEditModal from '~/components/shared/ItemEditModal.vue'
import { addItem, deleteDB, getItemById } from '~/utils/db'
import { useItemsStore } from '~/stores/items'
import {
  createDateOnlyTodo,
  createDateTimeTodo,
  createMealItem,
  createUnscheduledTodo,
} from '../helpers/factories'

vi.unmock('~/utils/db')

describe('ItemEditModal（3状態予定編集と状態遷移ルール）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    await deleteDB()
  })

  it('完了済みで executed_at が null の TODO を「日時なし」に変更する際、明示的な完了日時入力を必須にする', async () => {
    const todo = createDateTimeTodo({
      id: 'edit-done-null',
      title: '完了済み編集対象',
      is_completed: true,
      executed_at: null,
    })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    await nextTick()

    // 予定指定を「日時なし」へ切替
    const noneBtn = Array.from(document.body.querySelectorAll('.mode-btn')).find(b => b.textContent?.includes('日時なし')) as HTMLButtonElement
    noneBtn.click()
    await nextTick()

    // 完了日時入力ボックスが表示されること
    expect(document.body.textContent).toContain('完了日時を確認・確定してください')

    // 日時欄を空にして保存しようとしても DB は書き換わらない
    const execDateInput = document.body.querySelector<HTMLInputElement>('#edit-completed-date')!
    execDateInput.value = ''
    execDateInput.dispatchEvent(new Event('input'))
    await nextTick()

    const form = document.body.querySelector<HTMLFormElement>('form')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await nextTick()
    expect((await getItemById('edit-done-null'))?.schedule_mode).toBe('datetime')

    // 完了日時を明示入力して保存すると日時なしで保存される
    execDateInput.value = '2026-12-14'
    execDateInput.dispatchEvent(new Event('input'))
    const execTimeInput = document.body.querySelector<HTMLInputElement>('#edit-completed-time')!
    execTimeInput.value = '18:30'
    execTimeInput.dispatchEvent(new Event('input'))
    await nextTick()

    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.waitFor(async () => {
      const saved = await getItemById('edit-done-null')
      expect(saved?.schedule_mode).toBe('none')
      expect(saved?.is_completed).toBe(true)
      expect(saved?.executed_at?.getDate()).toBe(14)
      expect(saved?.executed_at?.getHours()).toBe(18)
      expect(saved?.executed_at?.getMinutes()).toBe(30)
    })

    wrapper.unmount()
  })

  it('食事ログ付き TODO を日時なしにしようとすると警告を表示し、食事ログを勝手に削除しない', async () => {
    const mealTodo = createMealItem({ id: 'edit-meal', scheduled_at: new Date(2026, 11, 15, 12, 0) })
    await addItem(mealTodo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: mealTodo },
      attachTo: document.body,
    })
    await nextTick()

    const noneBtn = Array.from(document.body.querySelectorAll('.mode-btn')).find(b => b.textContent?.includes('日時なし')) as HTMLButtonElement
    noneBtn.click()
    await nextTick()

    expect(document.body.textContent).toContain('食事ログ付きTODOには日付の指定が必要です')
    // DB 上の食事ログはそのまま保護されている
    const stored = await getItemById('edit-meal')
    expect(stored?.mealLog?.calories).toBe(500)

    wrapper.unmount()
  })

  it('未完了 TODO に手動実行日時がある場合、確認チェックなしで日時なし保存すると拒否され、チェック後に保存できる', async () => {
    const todo = createDateOnlyTodo({
      id: 'edit-pending-exec',
      title: '手動実行日時付き',
      is_completed: false,
      executed_at: new Date(2026, 11, 12, 10, 0),
    })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    await nextTick()

    const noneBtn = Array.from(document.body.querySelectorAll('.mode-btn')).find(b => b.textContent?.includes('日時なし')) as HTMLButtonElement
    noneBtn.click()
    await nextTick()

    // 同意チェック前は保存されない
    const form = document.body.querySelector<HTMLFormElement>('form')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await nextTick()
    expect((await getItemById('edit-pending-exec'))?.schedule_mode).toBe('date')

    // 同意チェックを入れて保存
    const consentBox = document.body.querySelector<HTMLInputElement>('.clear-executed-confirm input[type="checkbox"]')!
    consentBox.click()
    await nextTick()

    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.waitFor(async () => {
      const saved = await getItemById('edit-pending-exec')
      expect(saved?.schedule_mode).toBe('none')
      expect(saved?.executed_at).toBeNull()
    })

    wrapper.unmount()
  })

  it('日時なし TODO の種別を支出へ変更すると datetime モードが強制され、金額とともに保存できる', async () => {
    const todo = createUnscheduledTodo({ id: 'todo-to-expense', title: 'ランチ候補' })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    await nextTick()

    const expenseBtn = document.body.querySelector<HTMLButtonElement>('.type-expense')!
    expenseBtn.click()
    await nextTick()

    const amountInput = document.body.querySelector<HTMLInputElement>('#edit-amount')!
    amountInput.value = '1200'
    amountInput.dispatchEvent(new Event('input'))
    await nextTick()

    const form = document.body.querySelector<HTMLFormElement>('form')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))

    await vi.waitFor(async () => {
      const saved = await getItemById('todo-to-expense')
      expect(saved?.type).toBe('expense')
      expect(saved?.schedule_mode).toBe('datetime')
      expect(saved?.scheduled_at).toBeInstanceOf(Date)
      expect(saved?.scheduled_date).toBeNull()
      expect(saved?.amount).toBe(1200)
    })

    wrapper.unmount()
  })
})
