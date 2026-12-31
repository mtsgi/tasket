import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import ItemForm from '~/components/DailyView/ItemForm.vue'
import MealAiEstimator from '~/components/shared/MealAiEstimator.vue'
import UiPhotoUpload from '~/components/ui/UiPhotoUpload.vue'
import TodosPage from '~/pages/todos.vue'
import { addItem, deleteDB, getAllItems } from '~/utils/db'
import { useItemsStore } from '~/stores/items'
import { createDateTimeTodo } from '../helpers/factories'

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

describe('ItemForm（Enter キー入力による確定とエッジケース）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    await deleteDB()
  })

  it('アイテム名欄に enterkeyhint="done" が設定され、Enter キーで新規アイテムを作成できる', async () => {
    const wrapper = await mountSuspended(ItemForm, {
      props: { date: '2026-12-15' },
      attachTo: document.body,
    })
    await nextTick()

    const titleInput = wrapper.find<HTMLInputElement>('#title')
    expect(titleInput.attributes('enterkeyhint')).toBe('done')

    await titleInput.setValue('牛乳を買う')
    dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13 })

    await vi.waitFor(async () => {
      const saved = await getAllItems()
      expect(saved).toHaveLength(1)
      expect(saved[0]?.title).toBe('牛乳を買う')
      expect(saved[0]?.type).toBe('todo')
      expect(saved[0]?.schedule_mode).toBe('datetime')
    })

    // 作成後はタイトルがリセットされる
    expect(titleInput.element.value).toBe('')
    wrapper.unmount()
  })

  it('支出モードで金額欄に enterkeyhint="done" が設定され、Enter キーで金額付きアイテムを作成できる', async () => {
    const wrapper = await mountSuspended(ItemForm, {
      props: { date: '2026-12-15' },
      attachTo: document.body,
    })
    await nextTick()

    const expenseBtn = wrapper.find<HTMLButtonElement>('.type-expense')
    await expenseBtn.trigger('click')
    await nextTick()

    const titleInput = wrapper.find<HTMLInputElement>('#title')
    const amountInput = wrapper.find<HTMLInputElement>('#amount')
    expect(amountInput.attributes('enterkeyhint')).toBe('done')

    await titleInput.setValue('ランチ代')
    await amountInput.setValue('1280')
    dispatchKeydown(amountInput.element, { key: 'Enter', keyCode: 13 })

    await vi.waitFor(async () => {
      const saved = await getAllItems()
      expect(saved).toHaveLength(1)
      expect(saved[0]?.title).toBe('ランチ代')
      expect(saved[0]?.type).toBe('expense')
      expect(saved[0]?.amount).toBe(1280)
    })

    wrapper.unmount()
  })

  it('タイトル空または空白のみ、あるいは金額が負の値のときは Enter キーで作成されない', async () => {
    const wrapper = await mountSuspended(ItemForm, {
      props: { date: '2026-12-15' },
      attachTo: document.body,
    })
    await nextTick()

    const titleInput = wrapper.find<HTMLInputElement>('#title')
    await titleInput.setValue('   ')
    dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13 })
    await nextTick()
    expect(await getAllItems()).toHaveLength(0)

    // 支出モードで負の金額
    await wrapper.find('.type-expense').trigger('click')
    await nextTick()
    await titleInput.setValue('不正金額テスト')
    const amountInput = wrapper.find<HTMLInputElement>('#amount')
    await amountInput.setValue('-100')
    dispatchKeydown(amountInput.element, { key: 'Enter', keyCode: 13 })
    await nextTick()
    expect(await getAllItems()).toHaveLength(0)

    wrapper.unmount()
  })

  it('日本語 IME 変換中（isComposing: true / keyCode: 229）の Enter キーでは誤送信しない', async () => {
    const wrapper = await mountSuspended(ItemForm, {
      props: { date: '2026-12-15' },
      attachTo: document.body,
    })
    await nextTick()

    const titleInput = wrapper.find<HTMLInputElement>('#title')
    await titleInput.setValue('にほんご')

    const composingEvent = dispatchKeydown(titleInput.element, { key: 'Enter', isComposing: true, keyCode: 229 })
    expect(composingEvent.defaultPrevented).toBe(false)
    await nextTick()
    expect(await getAllItems()).toHaveLength(0)

    // Safari の compositionend 直後の keyCode === 229 は暗黙送信も抑止して送信しない
    const safariEvent = dispatchKeydown(titleInput.element, { key: 'Enter', isComposing: false, keyCode: 229 })
    expect(safariEvent.defaultPrevented).toBe(true)
    await nextTick()
    expect(await getAllItems()).toHaveLength(0)

    wrapper.unmount()
  })

  it('オートコンプリート候補の Enter 選択と競合せず、候補選択後の再 Enter で確定でき、候補未選択ならそのまま確定できる', async () => {
    await addItem(createDateTimeTodo({
      id: 'existing-1',
      title: 'コーヒー豆を買う',
      scheduled_at: new Date(2026, 11, 10, 10, 0),
    }))

    const wrapper = await mountSuspended(ItemForm, {
      props: { date: '2026-12-15' },
      attachTo: document.body,
    })
    const itemsStore = useItemsStore()
    await itemsStore.fetchItems({ force: true })
    await nextTick()

    const titleInput = wrapper.find<HTMLInputElement>('#title')
    await titleInput.trigger('focus')
    await titleInput.setValue('コーヒー')
    await nextTick()

    expect(wrapper.findAll('.suggestion-item')).toHaveLength(1)

    // ArrowDown で候補をハイライトし Enter → 候補選択のみ（送信されない）
    dispatchKeydown(titleInput.element, { key: 'ArrowDown' })
    await nextTick()
    dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13 })
    await nextTick()

    expect(titleInput.element.value).toBe('コーヒー豆を買う')
    expect(await getAllItems()).toHaveLength(1)

    // 再度 Enter で確定・作成される
    dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13 })
    await vi.waitFor(async () => {
      expect(await getAllItems()).toHaveLength(2)
    })

    // 候補が表示中でも未選択のまま Enter すれば入力値のまま作成される
    await titleInput.trigger('focus')
    await titleInput.setValue('コーヒー')
    await nextTick()
    expect(wrapper.findAll('.suggestion-item')).toHaveLength(1)

    dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13 })
    await vi.waitFor(async () => {
      const all = await getAllItems()
      expect(all).toHaveLength(3)
      expect(all.some(i => i.title === 'コーヒー')).toBe(true)
    })

    wrapper.unmount()
  })

  it('電卓 UI 操作中の Enter キーは電卓計算のみ実行し、フォームを誤送信しない', async () => {
    const wrapper = await mountSuspended(ItemForm, {
      props: { date: '2026-12-15' },
      attachTo: document.body,
    })
    await nextTick()

    await wrapper.find('.type-expense').trigger('click')
    await nextTick()

    const titleInput = wrapper.find<HTMLInputElement>('#title')
    await titleInput.setValue('書籍代')

    await wrapper.find('.calculator-button').trigger('click')
    await nextTick()

    // 電卓が開いている状態で式を入力し Enter を押す（金額欄由来でも送信されない）
    dispatchKeydown(window, { key: '1' })
    dispatchKeydown(window, { key: '0' })
    dispatchKeydown(window, { key: '0' })
    dispatchKeydown(window, { key: '+' })
    dispatchKeydown(window, { key: '2' })
    dispatchKeydown(window, { key: '5' })
    dispatchKeydown(window, { key: '0' })
    await nextTick()

    const amountInput = wrapper.find<HTMLInputElement>('#amount')
    dispatchKeydown(amountInput.element, { key: 'Enter', keyCode: 13 })
    await nextTick()

    expect(document.body.querySelector('.calculator .display')?.textContent?.trim()).toBe('350')
    expect(await getAllItems()).toHaveLength(0)

    wrapper.unmount()
  })

  it('備考 textarea で Enter キーを押してもフォーム送信されない', async () => {
    const wrapper = await mountSuspended(ItemForm, {
      props: { date: '2026-12-15' },
      attachTo: document.body,
    })
    await nextTick()

    await wrapper.find<HTMLInputElement>('#title').setValue('メモ付きタスク')
    const notesTextarea = wrapper.find<HTMLTextAreaElement>('#notes')
    await notesTextarea.setValue('1行目')
    dispatchKeydown(notesTextarea.element, { key: 'Enter', keyCode: 13 })
    await nextTick()

    expect(await getAllItems()).toHaveLength(0)
    wrapper.unmount()
  })

  it('食事ログ付き TODO の日付必須ガードを Enter キーでバイパスしない', async () => {
    const wrapper = await mountSuspended(ItemForm, {
      props: { date: '2026-12-15' },
      attachTo: document.body,
    })
    await nextTick()

    await wrapper.find<HTMLInputElement>('#title').setValue('朝ごはん')
    // 食事ログを開く
    await wrapper.find('.meal-log-toggle').trigger('click')
    await nextTick()
    // 予定状態を「日時なし」へ切替
    const noneBtn = wrapper.findAll('.mode-btn').find(b => b.text().includes('日時なし'))!
    await noneBtn.trigger('click')
    await nextTick()

    expect(wrapper.text()).toContain('食事ログ付きTODOには日付の指定が必要です')

    dispatchKeydown(wrapper.find<HTMLInputElement>('#title').element, { key: 'Enter', keyCode: 13 })
    await nextTick()
    expect(await getAllItems()).toHaveLength(0)

    wrapper.unmount()
  })

  it('送信処理中の Enter キー連打で二重送信されない', async () => {
    const wrapper = await mountSuspended(ItemForm, {
      props: { date: '2026-12-15' },
      attachTo: document.body,
    })
    const itemsStore = useItemsStore()
    let resolveCreate: (() => void) | undefined
    const createSpy = vi.spyOn(itemsStore, 'createItem').mockImplementation(
      () => new Promise((resolve) => {
        resolveCreate = () => resolve(createDateTimeTodo({ title: '連打テスト' }))
      }),
    )
    await nextTick()

    const titleInput = wrapper.find<HTMLInputElement>('#title')
    await titleInput.setValue('連打テスト')

    dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13 })
    dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13 })
    dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13 })
    await nextTick()

    expect(createSpy).toHaveBeenCalledTimes(1)

    resolveCreate?.()
    await nextTick()
    wrapper.unmount()
  })

  it('TODO専用画面 (/todos) の新規作成フォームでもタイトル欄の Enter キーで日時なし TODO を作成できる', async () => {
    const wrapper = await mountSuspended(TodosPage, { attachTo: document.body })
    await nextTick()

    const openFormBtn = wrapper.findAll('button').find(b => b.text().includes('TODOを追加'))!
    await openFormBtn.trigger('click')
    await nextTick()

    const titleInput = wrapper.find<HTMLInputElement>('#title')
    expect(titleInput.attributes('enterkeyhint')).toBe('done')

    await titleInput.setValue('TODO画面からEnter追加')
    dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13 })

    await vi.waitFor(async () => {
      const saved = await getAllItems()
      expect(saved).toHaveLength(1)
      expect(saved[0]?.title).toBe('TODO画面からEnter追加')
      expect(saved[0]?.schedule_mode).toBe('none')
    })

    expect(wrapper.text()).toContain('TODO画面からEnter追加')
    wrapper.unmount()
  })

  it('修飾キー併用 Enter（Shift+Enter 等）や長押し（repeat: true）は暗黙送信を抑止して未保存とする', async () => {
    const wrapper = await mountSuspended(ItemForm, {
      props: { date: '2026-12-15' },
      attachTo: document.body,
    })
    await nextTick()

    await wrapper.find('.type-expense').trigger('click')
    await nextTick()

    const titleInput = wrapper.find<HTMLInputElement>('#title')
    const amountInput = wrapper.find<HTMLInputElement>('#amount')
    await titleInput.setValue('修飾キーテスト')
    await amountInput.setValue('500')

    const titleShiftEnter = dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13, shiftKey: true })
    const titleRepeatEnter = dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13, repeat: true })
    const amountShiftEnter = dispatchKeydown(amountInput.element, { key: 'Enter', keyCode: 13, shiftKey: true })
    const amountCtrlEnter = dispatchKeydown(amountInput.element, { key: 'Enter', keyCode: 13, ctrlKey: true })
    const amountRepeatEnter = dispatchKeydown(amountInput.element, { key: 'Enter', keyCode: 13, repeat: true })
    await nextTick()

    expect(titleShiftEnter.defaultPrevented).toBe(true)
    expect(titleRepeatEnter.defaultPrevented).toBe(true)
    expect(amountShiftEnter.defaultPrevented).toBe(true)
    expect(amountCtrlEnter.defaultPrevented).toBe(true)
    expect(amountRepeatEnter.defaultPrevented).toBe(true)
    expect(await getAllItems()).toHaveLength(0)

    wrapper.unmount()
  })

  it('compositionend 直後に isComposing: false, keyCode: 13 で届く確定 Enter を抑止し、次の Enter で確定できる', async () => {
    const wrapper = await mountSuspended(ItemForm, {
      props: { date: '2026-12-15' },
      attachTo: document.body,
    })
    await nextTick()

    const titleInput = wrapper.find<HTMLInputElement>('#title')
    await titleInput.setValue('漢字変換確定')

    titleInput.element.dispatchEvent(new Event('compositionstart'))
    titleInput.element.dispatchEvent(new Event('compositionend'))
    const postCompEnter = dispatchKeydown(titleInput.element, { key: 'Enter', isComposing: false, keyCode: 13 })
    await nextTick()

    expect(postCompEnter.defaultPrevented).toBe(true)
    expect(await getAllItems()).toHaveLength(0)

    // 続けて通常 Enter を押せば作成される
    dispatchKeydown(titleInput.element, { key: 'Enter', isComposing: false, keyCode: 13 })
    await vi.waitFor(async () => {
      const saved = await getAllItems()
      expect(saved).toHaveLength(1)
      expect(saved[0]?.title).toBe('漢字変換確定')
    })

    wrapper.unmount()
  })

  it('電卓表示中の Enter はキャプチャフェーズで横取りされ、背後フォーム入力欄へ到達しない', async () => {
    const wrapper = await mountSuspended(ItemForm, {
      props: { date: '2026-12-15' },
      attachTo: document.body,
    })
    await nextTick()

    await wrapper.find('.type-expense').trigger('click')
    await nextTick()
    await wrapper.find<HTMLInputElement>('#title').setValue('キャプチャ確認')
    await wrapper.find('.calculator-button').trigger('click')
    await nextTick()

    const amountInput = wrapper.find<HTMLInputElement>('#amount').element
    const childListener = vi.fn()
    amountInput.addEventListener('keydown', childListener)

    const enterEvent = dispatchKeydown(amountInput, { key: 'Enter', keyCode: 13 })
    const postCompEvent = dispatchKeydown(amountInput, { key: 'Enter', isComposing: false, keyCode: 229 })
    await nextTick()

    expect(enterEvent.defaultPrevented).toBe(true)
    expect(postCompEvent.defaultPrevented).toBe(true)
    expect(childListener).not.toHaveBeenCalled()
    expect(await getAllItems()).toHaveLength(0)

    amountInput.removeEventListener('keydown', childListener)
    wrapper.unmount()
  })

  it('写真ギャラリー表示中・食事AI処理中・食事メモ textarea では Enter で誤送信しない', async () => {
    const wrapper = await mountSuspended(ItemForm, {
      props: { date: '2026-12-15' },
      attachTo: document.body,
    })
    await nextTick()

    const titleInput = wrapper.find<HTMLInputElement>('#title')
    await titleInput.setValue('ガード確認アイテム')

    // 食事ログを開き、食事メモ textarea で Enter → 送信されない
    await wrapper.find('.meal-log-toggle').trigger('click')
    await nextTick()
    const mealMemoTextarea = wrapper.find<HTMLTextAreaElement>('.meal-log-form textarea')
    await mealMemoTextarea.setValue('1行目メモ')
    dispatchKeydown(mealMemoTextarea.element, { key: 'Enter', keyCode: 13 })
    await nextTick()
    expect(await getAllItems()).toHaveLength(0)

    // 食事 AI 処理中（isMealAiBusy = true）はタイトル欄 Enter でも送信されない
    wrapper.findComponent(MealAiEstimator).vm.$emit('busy-change', true)
    await nextTick()
    const busyEnter = dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13 })
    await nextTick()
    expect(busyEnter.defaultPrevented).toBe(true)
    expect(await getAllItems()).toHaveLength(0)
    wrapper.findComponent(MealAiEstimator).vm.$emit('busy-change', false)
    await nextTick()

    // 写真ギャラリー表示中は Enter で preventDefault され送信されない
    wrapper.findComponent(UiPhotoUpload).vm.$emit('photo-added', 'data:image/png;base64,AAA')
    await nextTick()
    const openGalleryBtn = wrapper.findAll('button').find(b => b.text().includes('アルバムを表示'))!
    await openGalleryBtn.trigger('click')
    await nextTick()

    const galleryEnter = dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13 })
    await nextTick()
    expect(galleryEnter.defaultPrevented).toBe(true)
    expect(await getAllItems()).toHaveLength(0)

    wrapper.unmount()
  })

  it('/todos モードで「日付のみ」選択時に日付が空のままだと Enter でも required バリデーションで作成されない', async () => {
    const wrapper = await mountSuspended(ItemForm, {
      props: { todoOnly: true, defaultScheduleMode: 'none' },
      attachTo: document.body,
    })
    await nextTick()

    const dateOnlyBtn = wrapper.findAll('.mode-btn').find(b => b.text().includes('日付のみ'))!
    await dateOnlyBtn.trigger('click')
    await nextTick()

    const dateInput = wrapper.find<HTMLInputElement>('#form-target-date')
    await dateInput.setValue('')
    const titleInput = wrapper.find<HTMLInputElement>('#title')
    await titleInput.setValue('日付未入力TODO')
    await nextTick()

    dispatchKeydown(titleInput.element, { key: 'Enter', keyCode: 13 })
    await nextTick()
    expect(await getAllItems()).toHaveLength(0)

    wrapper.unmount()
  })
})
