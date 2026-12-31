/**
 * 表記揺れ修正ツール（TitleNormalizationTool / ExpenseRanking 連携）のコンポーネント統合テスト
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import TitleNormalizationTool from '~/components/settings/TitleNormalizationTool.vue'
import ExpenseRanking from '~/components/MonthlyView/ExpenseRanking.vue'
import { addItem, deleteDB, getAllItems } from '~/utils/db'
import {
  createDateOnlyTodo,
  createExpenseItem,
  createIncomeItem,
  createUnscheduledTodo,
} from '../helpers/factories'

vi.unmock('~/utils/db')

describe('TitleNormalizationTool コンポーネント', () => {
  const mountedWrappers: Array<VueWrapper<unknown>> = []

  async function mountTracked<T>(...args: Parameters<typeof mountSuspended<T>>) {
    const wrapper = await mountSuspended(...args)
    mountedWrappers.push(wrapper as unknown as VueWrapper<unknown>)
    return wrapper
  }

  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(async () => {
    while (mountedWrappers.length > 0) {
      mountedWrappers.pop()?.unmount()
    }
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    await deleteDB()
  })

  it('両方の入力欄でオートコンプリートが動作し、リアルタイム件数・種別フィルタ・確認ダイアログ・完了トースト・実行後の一括分類導線が正しく連携する', async () => {
    await addItem(createExpenseItem({
      id: 'exp-typo-1',
      title: 'こーひー',
      amount: 500,
      categoryId: 'expense-food',
    }))
    await addItem(createExpenseItem({
      id: 'exp-typo-2',
      title: 'こーひー',
      amount: 450,
    }))
    await addItem(createUnscheduledTodo({
      id: 'todo-typo',
      title: 'こーひー',
      notes: '買うリスト',
    }))
    await addItem(createExpenseItem({
      id: 'exp-canon',
      title: 'コーヒー',
      amount: 600,
      categoryId: 'expense-food',
    }))
    await addItem(createExpenseItem({
      id: 'exp-space',
      title: 'コーヒー ',
      amount: 300,
    }))
    await addItem(createDateOnlyTodo({
      id: 'todo-date-keep',
      title: 'こーひー',
      scheduled_date: '2026-12-20',
      mealLog: { calories: 50, memo: 'ブラック' },
    }))
    await addItem(createIncomeItem({
      id: 'inc-keep',
      title: 'こーひー',
      amount: 200,
    }))

    const wrapper = await mountTracked(TitleNormalizationTool, { attachTo: document.body })

    // 初期ロード（itemsStore.fetchItems）を待機
    const inputs = wrapper.findAll<HTMLInputElement>('input.ui-autocomplete-input')
    expect(inputs).toHaveLength(2)
    const sourceInput = inputs[0]!
    const targetInput = inputs[1]!

    // 修正対象タイトル入力 -> かな揺れ含むオートコンプリート候補が表示される
    await sourceInput.trigger('focus')
    await sourceInput.setValue('こーひ')
    await vi.waitFor(() => {
      const suggestions = wrapper.findAll('.suggestions-list .suggestion-item').map(el => el.text().trim())
      expect(suggestions).toContain('こーひー')
      expect(suggestions).toContain('コーヒー')
    })

    // 修正対象候補「こーひー」をクリック選択
    const sourceSuggestion = wrapper.findAll('.suggestions-list .suggestion-item')
      .find(el => el.text().trim() === 'こーひー')
    expect(sourceSuggestion).toBeDefined()
    await sourceSuggestion!.trigger('click')
    await nextTick()

    // 種別「すべて」でのリアルタイム件数と種別内訳を確認（TODO 2件・支出 2件・収入 1件 = 計5件）
    expect(wrapper.find('[data-testid="source-count"]').text()).toContain('変更対象: 5件')
    expect(wrapper.find('[data-testid="source-count"]').text()).toContain('TODO: 2')
    expect(wrapper.find('[data-testid="source-count"]').text()).toContain('支出: 2')
    expect(wrapper.find('[data-testid="source-count"]').text()).toContain('収入: 1')

    // 種別を「支出」に絞り込むと対象件数が 2件にリアルタイム更新される
    const expenseScopeBtn = wrapper.findAll('.scope-pill').find(btn => btn.text().trim() === '支出')
    expect(expenseScopeBtn).toBeDefined()
    await expenseScopeBtn!.trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="source-count"]').text()).toContain('変更対象: 2件')

    // 修正後タイトル側: trim後の重複（「コーヒー」と「コーヒー 」）が1件にまとまり、かつ sourceTitle（「こーひー」）は除外される
    await targetInput.trigger('focus')
    await targetInput.setValue('こーひ')
    await vi.waitFor(() => {
      const targetSuggestions = wrapper.findAll('.suggestions-list .suggestion-item').map(el => el.text().trim())
      expect(targetSuggestions).toEqual(['コーヒー'])
    })
    const targetSuggestion = wrapper.findAll('.suggestions-list .suggestion-item')
      .find(el => el.text().trim() === 'コーヒー')
    await targetSuggestion!.trigger('click')
    await nextTick()

    // 修正後タイトルの既存件数（1件）および統合後合計（3件）がリアルタイム表示される
    expect(wrapper.find('[data-testid="target-existing-count"]').text()).toContain('既存の該当件数: 1件')
    expect(wrapper.find('[data-testid="merged-total-count"]').text()).toContain('統合後の合計: 3件')

    // 実行前はカテゴリ混在の案内テキストのみ表示され、一括分類ボタンはまだ表示されない
    expect(wrapper.find('[data-testid="expense-category-hint"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="open-bulk-category-btn"]').exists()).toBe(false)

    // 「変更内容を確認」押下 -> 確認ダイアログが表示される
    const submitBtn = wrapper.find('button[type="submit"]')
    expect((submitBtn.element as HTMLButtonElement).disabled).toBe(false)
    await wrapper.find('form').trigger('submit')
    await nextTick()

    expect(document.body.textContent).toContain('2件のタイトルを「こーひー」→「コーヒー」に変更しますか？')

    // 確認ダイアログで「一括変更を実行」をクリック
    const confirmBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="confirm-bulk-rename-btn"]')
    expect(confirmBtn).not.toBeNull()
    confirmBtn!.click()

    // 完了トーストが表示される
    await vi.waitFor(() => {
      const toast = document.body.querySelector('[data-testid="title-normalization-toast"]')
      expect(toast?.textContent).toContain('2件のタイトルを「こーひー」から「コーヒー」に変更しました')
    })

    // 実行完了後は「「コーヒー」のカテゴリを一括分類」ボタンが表示される
    const bulkCategoryBtn = wrapper.find('[data-testid="open-bulk-category-btn"]')
    expect(bulkCategoryBtn.exists()).toBe(true)
    expect(bulkCategoryBtn.text()).toContain('「コーヒー」のカテゴリを一括分類')

    // 完了後に種別を「TODO」へ切り替えると、支出向け案内とボタンは非表示になる
    const todoScopeBtn = wrapper.findAll('.scope-pill').find(btn => btn.text().trim() === 'TODO')
    await todoScopeBtn!.trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="expense-category-hint"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="open-bulk-category-btn"]').exists()).toBe(false)

    // IndexedDB の実データ確認：支出2件のみ「コーヒー」へ変更、TODO/収入は未変更、カテゴリや食事ログも保持
    const stored = await getAllItems()
    const byId = new Map(stored.map(i => [i.id, i]))
    expect(byId.get('exp-typo-1')?.title).toBe('コーヒー')
    expect(byId.get('exp-typo-1')?.categoryId).toBe('expense-food')
    expect(byId.get('exp-typo-2')?.title).toBe('コーヒー')
    expect(byId.get('exp-typo-2')?.categoryId).toBeUndefined()
    expect(byId.get('todo-typo')?.title).toBe('こーひー')
    expect(byId.get('todo-date-keep')?.title).toBe('こーひー')
    expect(byId.get('todo-date-keep')?.mealLog?.calories).toBe(50)
    expect(byId.get('inc-keep')?.title).toBe('こーひー')
  })

  it('確認ダイアログ表示中にDBの対象アイテムが増減した場合は競合エラーを表示し、条件編集でエラーがクリアされる', async () => {
    await addItem(createExpenseItem({ id: 'c1', title: 'スタバ', amount: 500 }))

    const wrapper = await mountTracked(TitleNormalizationTool, { attachTo: document.body })
    const inputs = wrapper.findAll<HTMLInputElement>('input.ui-autocomplete-input')
    await vi.waitFor(() => {
      expect(useItemsStore().items).toHaveLength(1)
    })

    await inputs[0]!.setValue('スタバ')
    await inputs[1]!.setValue('スターバックス')
    await nextTick()

    await wrapper.find('form').trigger('submit')
    await nextTick()

    // 確認ダイアログ表示中に別タブ相当で同じタイトルのアイテムが追加された
    await addItem(createExpenseItem({ id: 'c2', title: 'スタバ', amount: 650 }))

    const confirmBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="confirm-bulk-rename-btn"]')
    confirmBtn!.click()

    await vi.waitFor(() => {
      expect(wrapper.find('[role="alert"]').text()).toContain('対象のデータが変更されました。件数を確認してやり直してください')
    })

    // 部分更新されず、ストアは最新2件へ再同期される
    expect(wrapper.find('[data-testid="source-count"]').text()).toContain('変更対象: 2件')
    const stored = await getAllItems()
    expect(stored.every(i => i.title === 'スタバ')).toBe(true)

    // 入力条件を変更すると過去のエラー表示が自動でクリアされる
    await inputs[1]!.setValue('Starbucks')
    await nextTick()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('支出ランキングから表記揺れ修正モーダルを「支出」初期値・全期間対象の注記付きで開ける', async () => {
    await addItem(createExpenseItem({ id: 'r1', title: 'ランチ', amount: 900 }))

    const wrapper = await mountTracked(ExpenseRanking, {
      props: {
        ranking: [{ title: 'ランチ', totalAmount: 900, count: 1 }],
      },
      attachTo: document.body,
    })

    const triggerBtn = wrapper.find('.normalize-trigger-btn')
    expect(triggerBtn.exists()).toBe(true)
    await triggerBtn.trigger('click')
    await nextTick()

    expect(document.body.textContent).toContain('表記揺れ修正ツール')
    expect(document.body.textContent).toContain('表示中の月・年に限らず、全期間のアイテムが対象になります。')
    const activePill = document.body.querySelector('.scope-pill.active')
    expect(activePill?.textContent?.trim()).toBe('支出')
  })
})
