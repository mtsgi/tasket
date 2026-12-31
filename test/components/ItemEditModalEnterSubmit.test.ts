import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import ItemEditModal from '~/components/shared/ItemEditModal.vue'
import MealAiEstimator from '~/components/shared/MealAiEstimator.vue'
import { addItem, deleteDB, getItemById } from '~/utils/db'
import { useItemsStore } from '~/stores/items'
import {
  createDateOnlyTodo,
  createDateTimeTodo,
  createExpenseItem,
  createMealItem,
} from '../helpers/factories'

vi.unmock('~/utils/db')

function dispatchKeydown(
  target: EventTarget,
  options: {
    key: string
    isComposing?: boolean
    keyCode?: number
    repeat?: boolean
    shiftKey?: boolean
    ctrlKey?: boolean
    altKey?: boolean
    metaKey?: boolean
  },
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: options.key,
    isComposing: options.isComposing ?? false,
    repeat: options.repeat ?? false,
    shiftKey: options.shiftKey ?? false,
    ctrlKey: options.ctrlKey ?? false,
    altKey: options.altKey ?? false,
    metaKey: options.metaKey ?? false,
    bubbles: true,
    cancelable: true,
  })
  if (options.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: options.keyCode })
  }
  target.dispatchEvent(event)
  return event
}

describe('ItemEditModal（Enter キー入力による確定とエッジケース）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    await deleteDB()
  })

  it('タイトル欄に enterkeyhint="done" が設定され、Enter キーで変更を保存してモーダルを閉じる', async () => {
    const todo = createDateTimeTodo({ id: 'edit-enter-title', title: '旧タイトル' })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    await nextTick()

    const titleInput = document.body.querySelector<HTMLInputElement>('#edit-title')!
    expect(titleInput.getAttribute('enterkeyhint')).toBe('done')

    titleInput.value = '新タイトル'
    titleInput.dispatchEvent(new Event('input'))
    await nextTick()

    dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13 })

    await vi.waitFor(async () => {
      const saved = await getItemById('edit-enter-title')
      expect(saved?.title).toBe('新タイトル')
    })
    expect(wrapper.emitted('close')).toBeTruthy()

    wrapper.unmount()
  })

  it('支出アイテムの金額欄に enterkeyhint="done" が設定され、Enter キーで金額変更を保存できる', async () => {
    const expense = createExpenseItem({
      id: 'edit-enter-amount',
      title: '昼食',
      amount: 800,
      scheduled_at: new Date(2026, 11, 15, 12, 0),
    })
    await addItem(expense)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: expense },
      attachTo: document.body,
    })
    await nextTick()

    const amountInput = document.body.querySelector<HTMLInputElement>('#edit-amount')!
    expect(amountInput.getAttribute('enterkeyhint')).toBe('done')

    amountInput.value = '1450'
    amountInput.dispatchEvent(new Event('input'))
    await nextTick()

    dispatchKeydown(amountInput, { key: 'Enter', keyCode: 13 })

    await vi.waitFor(async () => {
      const saved = await getItemById('edit-enter-amount')
      expect(saved?.amount).toBe(1450)
    })
    expect(wrapper.emitted('close')).toBeTruthy()

    wrapper.unmount()
  })

  it('金額が負の値のときは Enter キーでも min="0" バリデーションで保存されない', async () => {
    const expense = createExpenseItem({
      id: 'edit-negative-amount',
      title: '交通費',
      amount: 500,
      scheduled_at: new Date(2026, 11, 15, 9, 0),
    })
    await addItem(expense)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: expense },
      attachTo: document.body,
    })
    await nextTick()

    const amountInput = document.body.querySelector<HTMLInputElement>('#edit-amount')!
    amountInput.value = '-50'
    amountInput.dispatchEvent(new Event('input'))
    await nextTick()

    dispatchKeydown(amountInput, { key: 'Enter', keyCode: 13 })
    await nextTick()

    expect((await getItemById('edit-negative-amount'))?.amount).toBe(500)
    expect(wrapper.emitted('close')).toBeFalsy()

    wrapper.unmount()
  })

  it('日本語 IME 変換中（isComposing: true / keyCode: 229）の Enter キーでは誤送信しない', async () => {
    const todo = createDateTimeTodo({ id: 'edit-ime', title: '初期値' })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    await nextTick()

    const titleInput = document.body.querySelector<HTMLInputElement>('#edit-title')!
    titleInput.value = 'へんかんちゅう'
    titleInput.dispatchEvent(new Event('input'))
    await nextTick()

    dispatchKeydown(titleInput, { key: 'Enter', isComposing: true, keyCode: 229 })
    await nextTick()
    expect((await getItemById('edit-ime'))?.title).toBe('初期値')
    expect(wrapper.emitted('close')).toBeFalsy()

    const safariEvent = dispatchKeydown(titleInput, { key: 'Enter', isComposing: false, keyCode: 229 })
    expect(safariEvent.defaultPrevented).toBe(true)
    await nextTick()
    expect((await getItemById('edit-ime'))?.title).toBe('初期値')
    expect(wrapper.emitted('close')).toBeFalsy()

    wrapper.unmount()
  })

  it('オートコンプリート候補を Enter で選択しても編集モーダルは保存されず、候補反映のみ行う', async () => {
    const todo = createDateTimeTodo({
      id: 'edit-ac-target',
      title: '買い物',
      scheduled_at: new Date(2026, 11, 15, 10, 0),
    })
    const other = createDateTimeTodo({
      id: 'edit-ac-suggest',
      title: '買い物リスト確認',
      scheduled_at: new Date(2026, 11, 10, 10, 0),
    })
    await addItem(todo)
    await addItem(other)

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })
    await nextTick()

    const titleInput = document.body.querySelector<HTMLInputElement>('#edit-title')!
    titleInput.dispatchEvent(new Event('focus'))
    titleInput.value = '買い物リスト'
    titleInput.dispatchEvent(new Event('input'))
    await nextTick()

    expect(document.body.querySelectorAll('.suggestion-item')).toHaveLength(1)

    dispatchKeydown(titleInput, { key: 'ArrowDown' })
    await nextTick()
    dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13 })
    await nextTick()

    expect(titleInput.value).toBe('買い物リスト確認')
    expect((await getItemById('edit-ac-target'))?.title).toBe('買い物')
    expect(wrapper.emitted('close')).toBeFalsy()

    wrapper.unmount()
  })

  it('電卓モーダル操作中の Enter キーでは電卓計算のみ実行され、編集保存されない', async () => {
    const expense = createExpenseItem({
      id: 'edit-calc-enter',
      title: 'カフェ',
      amount: 500,
      scheduled_at: new Date(2026, 11, 15, 15, 0),
    })
    await addItem(expense)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: expense },
      attachTo: document.body,
    })
    await nextTick()

    const calcBtn = document.body.querySelector<HTMLButtonElement>('.calculator-button')!
    calcBtn.click()
    await nextTick()

    dispatchKeydown(window, { key: '+' })
    dispatchKeydown(window, { key: '3' })
    dispatchKeydown(window, { key: '0' })
    dispatchKeydown(window, { key: '0' })
    await nextTick()

    const amountInput = document.body.querySelector<HTMLInputElement>('#edit-amount')!
    dispatchKeydown(amountInput, { key: 'Enter', keyCode: 13 })
    await nextTick()

    expect(document.body.querySelector('.calculator .display')?.textContent?.trim()).toBe('800')
    expect((await getItemById('edit-calc-enter'))?.amount).toBe(500)
    expect(wrapper.emitted('close')).toBeFalsy()

    wrapper.unmount()
  })

  it('備考 textarea で Enter キーを押しても編集保存されない', async () => {
    const todo = createDateTimeTodo({ id: 'edit-notes-enter', title: 'メモ編集テスト' })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    await nextTick()

    const notesTextarea = document.body.querySelector<HTMLTextAreaElement>('#edit-notes')!
    notesTextarea.value = '変更後メモ'
    notesTextarea.dispatchEvent(new Event('input'))
    await nextTick()

    dispatchKeydown(notesTextarea, { key: 'Enter', keyCode: 13 })
    await nextTick()

    expect((await getItemById('edit-notes-enter'))?.notes).toBe('')
    expect(wrapper.emitted('close')).toBeFalsy()

    wrapper.unmount()
  })

  it('食事ログ付き TODO の日付必須ガードを Enter キーでバイパスしない', async () => {
    const mealTodo = createMealItem({ id: 'edit-meal-enter', scheduled_at: new Date(2026, 11, 15, 12, 0) })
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

    const titleInput = document.body.querySelector<HTMLInputElement>('#edit-title')!
    dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13 })
    await nextTick()

    const stored = await getItemById('edit-meal-enter')
    expect(stored?.schedule_mode).toBe('datetime')
    expect(stored?.mealLog?.calories).toBe(500)
    expect(wrapper.emitted('close')).toBeFalsy()

    wrapper.unmount()
  })

  it('未完了・手動実行日時あり TODO を日時なしにする際、同意チェックなしの Enter は拒否されチェック後の Enter で保存できる', async () => {
    const todo = createDateOnlyTodo({
      id: 'edit-clear-confirm-enter',
      title: '実行日時付きタスク',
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

    const titleInput = document.body.querySelector<HTMLInputElement>('#edit-title')!
    dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13 })
    await nextTick()

    expect((await getItemById('edit-clear-confirm-enter'))?.schedule_mode).toBe('date')
    expect(document.body.textContent).toContain('実行日時のクリアに同意してから保存してください')

    // 同意チェック後に Enter で保存できる
    const consentBox = document.body.querySelector<HTMLInputElement>('.clear-executed-confirm input[type="checkbox"]')!
    consentBox.click()
    await nextTick()

    dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13 })
    await vi.waitFor(async () => {
      const saved = await getItemById('edit-clear-confirm-enter')
      expect(saved?.schedule_mode).toBe('none')
      expect(saved?.executed_at).toBeNull()
    })

    wrapper.unmount()
  })

  it('完了済み（executed_at: null）TODO を日時なしにする際、完了日時未入力の Enter は拒否され入力後の Enter で保存できる', async () => {
    const todo = createDateTimeTodo({
      id: 'edit-completed-confirm-enter',
      title: '完了日時確認タスク',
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
    execDateInput.value = ''
    execDateInput.dispatchEvent(new Event('input'))
    await nextTick()

    const titleInput = document.body.querySelector<HTMLInputElement>('#edit-title')!
    dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13 })
    await nextTick()

    expect((await getItemById('edit-completed-confirm-enter'))?.schedule_mode).toBe('datetime')

    // 完了日時を入力してタイトル欄で Enter → 保存される
    execDateInput.value = '2026-12-14'
    execDateInput.dispatchEvent(new Event('input'))
    const execTimeInput = document.body.querySelector<HTMLInputElement>('#edit-completed-time')!
    execTimeInput.value = '18:30'
    execTimeInput.dispatchEvent(new Event('input'))
    await nextTick()

    dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13 })
    await vi.waitFor(async () => {
      const saved = await getItemById('edit-completed-confirm-enter')
      expect(saved?.schedule_mode).toBe('none')
      expect(saved?.executed_at?.getHours()).toBe(18)
      expect(saved?.executed_at?.getMinutes()).toBe(30)
    })

    wrapper.unmount()
  })

  it('送信中の Enter キー連打で二重送信されない', async () => {
    const todo = createDateTimeTodo({ id: 'edit-double-submit', title: '二重送信テスト' })
    await addItem(todo)

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    let resolveUpdate: (() => void) | undefined
    const updateSpy = vi.spyOn(itemsStore, 'updateItemWithEdit').mockImplementation(
      () => new Promise((resolve) => {
        resolveUpdate = () => resolve(todo)
      }),
    )
    await nextTick()

    const titleInput = document.body.querySelector<HTMLInputElement>('#edit-title')!
    titleInput.value = '連打後タイトル'
    titleInput.dispatchEvent(new Event('input'))
    await nextTick()

    dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13 })
    dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13 })
    dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13 })
    await nextTick()

    expect(updateSpy).toHaveBeenCalledTimes(1)

    resolveUpdate?.()
    await nextTick()
    wrapper.unmount()
  })

  it('フッターの保存ボタンクリックでも変更を保存できる', async () => {
    const todo = createDateTimeTodo({ id: 'edit-footer-save', title: 'ボタン保存前' })
    await addItem(todo)
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })

    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    await nextTick()

    const titleInput = document.body.querySelector<HTMLInputElement>('#edit-title')!
    titleInput.value = 'ボタン保存後'
    titleInput.dispatchEvent(new Event('input'))
    await nextTick()

    const saveBtn = Array.from(document.body.querySelectorAll('.ui-modal__footer button')).find(b => b.textContent?.includes('保存')) as HTMLButtonElement
    saveBtn.click()

    await vi.waitFor(async () => {
      const saved = await getItemById('edit-footer-save')
      expect(saved?.title).toBe('ボタン保存後')
    })

    wrapper.unmount()
  })

  it('修飾キー併用 Enter（Shift+Enter 等）や長押し（repeat: true）は暗黙送信を抑止して未保存とする', async () => {
    const expense = createExpenseItem({
      id: 'edit-modifier-enter',
      title: '修飾キー編集前',
      amount: 1000,
      scheduled_at: new Date(2026, 11, 15, 12, 0),
    })
    await addItem(expense)
    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: expense },
      attachTo: document.body,
    })
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })
    await nextTick()

    const titleInput = document.body.querySelector<HTMLInputElement>('#edit-title')!
    const amountInput = document.body.querySelector<HTMLInputElement>('#edit-amount')!
    titleInput.value = '修飾キー編集後'
    titleInput.dispatchEvent(new Event('input'))
    amountInput.value = '2000'
    amountInput.dispatchEvent(new Event('input'))
    await nextTick()

    const titleShiftEnter = dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13, shiftKey: true })
    const titleRepeatEnter = dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13, repeat: true })
    const amountShiftEnter = dispatchKeydown(amountInput, { key: 'Enter', keyCode: 13, shiftKey: true })
    const amountMetaEnter = dispatchKeydown(amountInput, { key: 'Enter', keyCode: 13, metaKey: true })
    const amountRepeatEnter = dispatchKeydown(amountInput, { key: 'Enter', keyCode: 13, repeat: true })
    await nextTick()

    expect(titleShiftEnter.defaultPrevented).toBe(true)
    expect(titleRepeatEnter.defaultPrevented).toBe(true)
    expect(amountShiftEnter.defaultPrevented).toBe(true)
    expect(amountMetaEnter.defaultPrevented).toBe(true)
    expect(amountRepeatEnter.defaultPrevented).toBe(true)
    expect((await getItemById('edit-modifier-enter'))?.title).toBe('修飾キー編集前')
    expect((await getItemById('edit-modifier-enter'))?.amount).toBe(1000)
    expect(wrapper.emitted('close')).toBeFalsy()

    wrapper.unmount()
  })

  it('compositionend 直後に isComposing: false, keyCode: 13 で届く確定 Enter を抑止し、次の Enter で保存できる', async () => {
    const todo = createDateTimeTodo({ id: 'edit-post-comp-enter', title: '変換前' })
    await addItem(todo)
    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: todo },
      attachTo: document.body,
    })
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })
    await nextTick()

    const titleInput = document.body.querySelector<HTMLInputElement>('#edit-title')!
    titleInput.value = '変換後タイトル'
    titleInput.dispatchEvent(new Event('input'))
    await nextTick()

    titleInput.dispatchEvent(new Event('compositionstart'))
    titleInput.dispatchEvent(new Event('compositionend'))
    const postCompEnter = dispatchKeydown(titleInput, { key: 'Enter', isComposing: false, keyCode: 13 })
    await nextTick()

    expect(postCompEnter.defaultPrevented).toBe(true)
    expect((await getItemById('edit-post-comp-enter'))?.title).toBe('変換前')
    expect(wrapper.emitted('close')).toBeFalsy()

    dispatchKeydown(titleInput, { key: 'Enter', isComposing: false, keyCode: 13 })
    await vi.waitFor(async () => {
      expect((await getItemById('edit-post-comp-enter'))?.title).toBe('変換後タイトル')
    })
    expect(wrapper.emitted('close')).toBeTruthy()

    wrapper.unmount()
  })

  it('電卓表示中の Enter はキャプチャフェーズで横取りされ、背後フォーム入力欄へ到達しない', async () => {
    const expense = createExpenseItem({
      id: 'edit-calc-capture',
      title: 'キャプチャ確認',
      amount: 500,
      scheduled_at: new Date(2026, 11, 15, 15, 0),
    })
    await addItem(expense)
    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: expense },
      attachTo: document.body,
    })
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })
    await nextTick()

    document.body.querySelector<HTMLButtonElement>('.calculator-button')!.click()
    await nextTick()

    const amountInput = document.body.querySelector<HTMLInputElement>('#edit-amount')!
    const childListener = vi.fn()
    amountInput.addEventListener('keydown', childListener)

    const enterEvent = dispatchKeydown(amountInput, { key: 'Enter', keyCode: 13 })
    const postCompEvent = dispatchKeydown(amountInput, { key: 'Enter', isComposing: false, keyCode: 229 })
    await nextTick()

    expect(enterEvent.defaultPrevented).toBe(true)
    expect(postCompEvent.defaultPrevented).toBe(true)
    expect(childListener).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toBeFalsy()

    amountInput.removeEventListener('keydown', childListener)
    wrapper.unmount()
  })

  it('写真ギャラリー表示中・食事AI処理中・食事メモ textarea では Enter で誤保存しない', async () => {
    const mealTodo = {
      ...createMealItem({ id: 'edit-guards-enter', title: '昼食', scheduled_at: new Date(2026, 11, 15, 12, 0) }),
      photos: ['data:image/png;base64,AAA'],
    }
    await addItem(mealTodo)
    const wrapper = await mountSuspended(ItemEditModal, {
      props: { item: mealTodo },
      attachTo: document.body,
    })
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })
    await nextTick()

    const titleInput = document.body.querySelector<HTMLInputElement>('#edit-title')!
    titleInput.value = '変更タイトル'
    titleInput.dispatchEvent(new Event('input'))
    await nextTick()

    // 食事メモ textarea で Enter → 保存されない
    const mealMemoTextarea = document.body.querySelector<HTMLTextAreaElement>('.meal-log-form textarea')!
    mealMemoTextarea.value = 'メモ変更'
    mealMemoTextarea.dispatchEvent(new Event('input'))
    dispatchKeydown(mealMemoTextarea, { key: 'Enter', keyCode: 13 })
    await nextTick()
    expect((await getItemById('edit-guards-enter'))?.title).toBe('昼食')

    // 食事 AI 処理中（isMealAiBusy = true）はタイトル欄 Enter でも保存されない
    wrapper.findComponent(MealAiEstimator).vm.$emit('busy-change', true)
    await nextTick()
    const busyEnter = dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13 })
    await nextTick()
    expect(busyEnter.defaultPrevented).toBe(true)
    expect((await getItemById('edit-guards-enter'))?.title).toBe('昼食')
    wrapper.findComponent(MealAiEstimator).vm.$emit('busy-change', false)
    await nextTick()

    // 写真ギャラリー表示中は Enter で preventDefault され保存されない
    const openGalleryBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('アルバムを表示')) as HTMLButtonElement
    openGalleryBtn.click()
    await nextTick()

    const galleryEnter = dispatchKeydown(titleInput, { key: 'Enter', keyCode: 13 })
    await nextTick()
    expect(galleryEnter.defaultPrevented).toBe(true)
    expect((await getItemById('edit-guards-enter'))?.title).toBe('昼食')
    expect(wrapper.emitted('close')).toBeFalsy()

    wrapper.unmount()
  })
})
