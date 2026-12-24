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

  it('別タブで写真・食事ログ・実績日時・カテゴリ・備考が並行更新されても、タイトルのみ編集した保存で上書きしない', async () => {
    const { updateItem } = await import('~/utils/db')
    const initialExec = new Date(2026, 11, 10, 9, 15, 30, 456)
    const todo = createDateOnlyTodo({
      id: 'partial-merge-todo',
      title: '元のタイトル',
      scheduled_date: '2026-12-10',
      executed_at: initialExec,
      notes: '元のメモ',
    })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    await nextTick()

    // 別タブが写真・食事ログ・実績日時（秒・ミリ秒あり）・重要フラグ・備考を更新
    const concurrentExec = new Date(2026, 11, 12, 18, 45, 59, 789)
    const concurrentPhoto = 'data:image/png;base64,CONCURRENTPHOTO'
    await updateItem('partial-merge-todo', {
      photos: [concurrentPhoto],
      mealLog: { calories: 640, memo: '別タブ食事' },
      executed_at: concurrentExec,
      is_important: true,
      notes: '別タブのメモ',
    })

    // こちらのタブではタイトルだけを編集して保存
    const titleInput = document.body.querySelector<HTMLInputElement>('#edit-title')!
    titleInput.value = 'タイトルのみ更新'
    titleInput.dispatchEvent(new Event('input'))
    await nextTick()

    const form = document.body.querySelector<HTMLFormElement>('form')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))

    await vi.waitFor(async () => {
      const saved = await getItemById('partial-merge-todo')
      expect(saved?.title).toBe('タイトルのみ更新')
      expect(saved?.photos).toEqual([concurrentPhoto])
      expect(saved?.mealLog).toEqual({ calories: 640, memo: '別タブ食事' })
      expect(saved?.executed_at?.getTime()).toBe(concurrentExec.getTime())
      expect(saved?.is_important).toBe(true)
      expect(saved?.notes).toBe('別タブのメモ')
    })

    wrapper.unmount()
  })

  it('別タブで食事ログが並行追加された場合、日時なしへの変更を拒否して食事ログを保護する', async () => {
    const { updateItem } = await import('~/utils/db')
    const todo = createDateOnlyTodo({
      id: 'concurrent-meal-todo',
      title: '昼食予定',
      scheduled_date: '2026-12-15',
    })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    await nextTick()

    // 別タブが食事ログを並行追加
    await updateItem('concurrent-meal-todo', {
      mealLog: { calories: 550, memo: '並行追加ランチ' },
    })

    // こちら側で日時なしを選択して保存
    const noneBtn = Array.from(document.body.querySelectorAll('.mode-btn')).find(b => b.textContent?.includes('日時なし')) as HTMLButtonElement
    noneBtn.click()
    await nextTick()

    const form = document.body.querySelector<HTMLFormElement>('form')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('食事ログ付きTODOは予定を解除できません')
    })

    const stored = await getItemById('concurrent-meal-todo')
    expect(stored?.schedule_mode).toBe('date')
    expect(stored?.mealLog).toEqual({ calories: 550, memo: '並行追加ランチ' })

    wrapper.unmount()
  })

  it('実績日時クリア確認後に別タブで実績日時が変更された場合、削除せず再確認を要求する', async () => {
    const { updateItem } = await import('~/utils/db')
    const initialExec = new Date(2026, 11, 12, 10, 0, 15, 250)
    const updatedExec = new Date(2026, 11, 13, 14, 30, 45, 500)
    const todo = createDateOnlyTodo({
      id: 'edit-stale-confirm',
      title: '確認競合テスト',
      is_completed: false,
      executed_at: initialExec,
    })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    await nextTick()

    // 日時なしへ切替えて確認チェックを入れる（この時点の対象は initialExec）
    const noneBtn = Array.from(document.body.querySelectorAll('.mode-btn')).find(b => b.textContent?.includes('日時なし')) as HTMLButtonElement
    noneBtn.click()
    await nextTick()

    const consentBox = document.body.querySelector<HTMLInputElement>('.clear-executed-confirm input[type="checkbox"]')!
    consentBox.click()
    await nextTick()

    // 保存直前に別タブで実績日時が updatedExec に更新された
    await updateItem('edit-stale-confirm', { executed_at: updatedExec })

    // 送信してもスナップショット不一致で削除されず再確認を要求する
    const form = document.body.querySelector<HTMLFormElement>('form')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('他のタブで実行日時が変更されたため')
    })
    const afterFirstSubmit = await getItemById('edit-stale-confirm')
    expect(afterFirstSubmit?.schedule_mode).toBe('date')
    expect(afterFirstSubmit?.executed_at?.getTime()).toBe(updatedExec.getTime())

    // 再確認チェックを入れて再度送信するとクリアが確定する
    const reconfirmBox = document.body.querySelector<HTMLInputElement>('.clear-executed-confirm input[type="checkbox"]')!
    expect(reconfirmBox.checked).toBe(false)
    reconfirmBox.click()
    await nextTick()

    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.waitFor(async () => {
      const finalSaved = await getItemById('edit-stale-confirm')
      expect(finalSaved?.schedule_mode).toBe('none')
      expect(finalSaved?.executed_at).toBeNull()
    })

    wrapper.unmount()
  })

  it('予定日と実績日が異なる TODO でタイトル編集・予定日変更・予定状態切替を行っても実績日時の日付・秒・ミリ秒を完全保持する', async () => {
    const { getItemAggregationDate } = await import('~/utils/itemSchedule')
    const exactExec = new Date(2026, 11, 12, 15, 30, 45, 678)
    const todo = createDateOnlyTodo({
      id: 'independent-dates-todo',
      title: '予定日と実績日が異なるタスク',
      scheduled_date: '2026-12-10',
      is_completed: true,
      executed_at: exactExec,
    })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    // 1) 予定日を変更しても実績日時（12/12 15:30:45.678）は変化しない
    const wrapper1 = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    await nextTick()

    const schedDateInput = document.body.querySelector<HTMLInputElement>('#edit-date')!
    schedDateInput.value = '2026-12-11'
    schedDateInput.dispatchEvent(new Event('input'))
    await nextTick()

    const form1 = document.body.querySelector<HTMLFormElement>('form')!
    form1.dispatchEvent(new Event('submit', { cancelable: true }))

    let afterReschedule = await getItemById('independent-dates-todo')
    await vi.waitFor(async () => {
      afterReschedule = await getItemById('independent-dates-todo')
      expect(afterReschedule?.schedule_mode).toBe('date')
      expect(afterReschedule?.scheduled_date).toBe('2026-12-11')
    })
    expect(afterReschedule!.executed_at?.getTime()).toBe(exactExec.getTime())
    // date モードの集計日は予定日（2026-12-11）
    expect(getItemAggregationDate(afterReschedule!, 0)).toBe('2026-12-11')
    wrapper1.unmount()

    // 2) 完了済み TODO を日時なしへ切り替えても実績日時（12/12 15:30:45.678）を秒・ミリ秒まで保持し、集計日は実績日（2026-12-12）へ移行
    const wrapper2 = await mountSuspended(ItemEditModal, {
      props: { item: afterReschedule! },
      attachTo: document.body,
    })
    await nextTick()

    const noneBtn = Array.from(document.body.querySelectorAll('.mode-btn')).find(b => b.textContent?.includes('日時なし')) as HTMLButtonElement
    noneBtn.click()
    await nextTick()

    const form2 = document.body.querySelector<HTMLFormElement>('form')!
    form2.dispatchEvent(new Event('submit', { cancelable: true }))

    let afterUnschedule = await getItemById('independent-dates-todo')
    await vi.waitFor(async () => {
      afterUnschedule = await getItemById('independent-dates-todo')
      expect(afterUnschedule?.schedule_mode).toBe('none')
    })
    expect(afterUnschedule!.executed_at?.getTime()).toBe(exactExec.getTime())
    // 完了済み none モードの集計日は実績日（2026-12-12）
    expect(getItemAggregationDate(afterUnschedule!, 0)).toBe('2026-12-12')
    wrapper2.unmount()
  })

  it('完了済み TODO（executed_at: null）の完了日時確定中に別タブで実績日時が設定された場合、上書きせず再確認を要求し最新の実績日時（秒・ミリ秒含む）を保持する', async () => {
    const { updateItem } = await import('~/utils/db')
    const todo = createDateTimeTodo({
      id: 'edit-completed-at-exec-race',
      title: '完了日時競合タスク',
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

    // 「日時なし」へ切替（確認開始スナップショット: isCompleted=true, executedAtMs=null）
    const noneBtn = Array.from(document.body.querySelectorAll('.mode-btn')).find(b => b.textContent?.includes('日時なし')) as HTMLButtonElement
    noneBtn.click()
    await nextTick()

    const execDateInput = document.body.querySelector<HTMLInputElement>('#edit-completed-date')!
    const execTimeInput = document.body.querySelector<HTMLInputElement>('#edit-completed-time')!
    execDateInput.value = '2026-12-14'
    execDateInput.dispatchEvent(new Event('input'))
    execTimeInput.value = '18:00'
    execTimeInput.dispatchEvent(new Event('input'))
    await nextTick()

    // 送信直前に別タブが実績日時（秒・ミリ秒あり）を設定
    const concurrentExec = new Date(2026, 11, 14, 15, 30, 45, 678)
    await updateItem('edit-completed-at-exec-race', { executed_at: concurrentExec })

    // 送信しても別タブの実績日時を上書きせず再確認を要求する
    const form = document.body.querySelector<HTMLFormElement>('form')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('他のタブで実行日時が設定されたため')
    })

    const afterConflict = await getItemById('edit-completed-at-exec-race')
    expect(afterConflict?.schedule_mode).toBe('datetime')
    expect(afterConflict?.executed_at?.getTime()).toBe(concurrentExec.getTime())
    // フォームにも最新の実績日時（15:30）が反映されている
    expect(document.body.querySelector<HTMLInputElement>('#edit-completed-time')?.value).toBe('15:30')

    // 最新の内容を確認して再度保存すると、別タブの実績日時を秒・ミリ秒ごと保持して予定解除される
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.waitFor(async () => {
      const saved = await getItemById('edit-completed-at-exec-race')
      expect(saved?.schedule_mode).toBe('none')
      expect(saved?.is_completed).toBe(true)
      expect(saved?.executed_at?.getTime()).toBe(concurrentExec.getTime())
    })

    wrapper.unmount()
  })

  it('完了済み TODO（executed_at: null）の完了日時確定中に別タブで未完了へ変更された場合、上書きせず再確認を要求する', async () => {
    const { updateItem } = await import('~/utils/db')
    const todo = createDateOnlyTodo({
      id: 'edit-completed-at-status-race',
      title: '完了状態競合タスク',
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

    const noneBtn = Array.from(document.body.querySelectorAll('.mode-btn')).find(b => b.textContent?.includes('日時なし')) as HTMLButtonElement
    noneBtn.click()
    await nextTick()

    const execDateInput = document.body.querySelector<HTMLInputElement>('#edit-completed-date')!
    const execTimeInput = document.body.querySelector<HTMLInputElement>('#edit-completed-time')!
    execDateInput.value = '2026-12-14'
    execDateInput.dispatchEvent(new Event('input'))
    execTimeInput.value = '19:00'
    execTimeInput.dispatchEvent(new Event('input'))
    await nextTick()

    // 送信直前に別タブが未完了へ戻した
    await updateItem('edit-completed-at-status-race', { is_completed: false })

    const form = document.body.querySelector<HTMLFormElement>('form')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('他のタブでアイテムの状態が変更されました')
    })

    const afterConflict = await getItemById('edit-completed-at-status-race')
    expect(afterConflict?.schedule_mode).toBe('date')
    expect(afterConflict?.is_completed).toBe(false)
    expect(afterConflict?.executed_at).toBeNull()

    // 最新状態を確認して再度保存すると、未完了・日時なし（executed_at: null）として保存される
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.waitFor(async () => {
      const saved = await getItemById('edit-completed-at-status-race')
      expect(saved?.schedule_mode).toBe('none')
      expect(saved?.is_completed).toBe(false)
      expect(saved?.executed_at).toBeNull()
    })

    wrapper.unmount()
  })
})
