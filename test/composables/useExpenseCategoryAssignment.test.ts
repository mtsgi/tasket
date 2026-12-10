import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { computed, ref } from 'vue'
import type { Item, ItemType } from '~/types/item'
import { useExpenseCategoryAssignment } from '~/composables/useExpenseCategoryAssignment'
import { useExpenseCategoriesStore } from '~/stores/expenseCategories'
import { useItemsStore } from '~/stores/items'
import { useSettingsStore } from '~/stores/settings'
import { useStatistics } from '~/composables/useStatistics'
import { defaultExpenseCategories, groupExpenseCategories, matchesCategory } from '~/utils/expenseCategories'
import { createExpenseItem, createIncomeItem, createItem } from '../helpers/factories'

const food = 'expense-food'
const transit = 'expense-transport'
const other = 'expense-other'

function form(initial?: Item) {
  const title = ref(initial?.title ?? 'Lunch')
  const type = ref<ItemType>(initial?.type ?? 'expense')
  const scheduledAt = computed(() => new Date('2026-12-09T12:00:00'))
  return { title, type, ...useExpenseCategoryAssignment(title, type, scheduledAt, initial) }
}

beforeEach(() => {
  setActivePinia(createPinia())
  useExpenseCategoriesStore().categories = [...defaultExpenseCategories]
})

describe('支出カテゴリの自動補完', () => {
  it('履歴の完全一致・支出・有効カテゴリ・予定日時で直近を選ぶ', () => {
    useItemsStore().items = [
      createExpenseItem({ title: 'Lunch', categoryId: transit, scheduled_at: new Date('2026-12-06T12:00:00') }),
      createExpenseItem({ title: 'Lunch', categoryId: food, scheduled_at: new Date('2026-12-07T12:00:00') }),
      createExpenseItem({ title: 'Lunch', categoryId: 'deleted', scheduled_at: new Date('2026-12-08T12:00:00') }),
      createExpenseItem({ title: 'lunch', categoryId: transit, scheduled_at: new Date('2026-12-08T12:00:00') }),
      createExpenseItem({ title: 'Lunch', categoryId: transit, scheduled_at: new Date('2026-12-10T12:00:00') }),
      createIncomeItem({ title: 'Lunch', categoryId: transit, scheduled_at: new Date('2026-12-08T12:00:00') }),
    ]
    expect(form().category.value).toBe(food)
  })

  it('プリセットを優先し、手動選択と明示的な未分類を種別切り替えやタイトル変更から保護する', () => {
    useItemsStore().items = [createExpenseItem({ title: 'Lunch', categoryId: food })]
    const draft = form()
    expect(draft.category.value).toBe(food)
    draft.preset.value = transit
    expect(draft.category.value).toBe(transit)
    draft.preset.value = undefined
    expect(draft.category.value).toBe(food)
    draft.category.value = other
    draft.type.value = 'income'
    expect(draft.changes()).toEqual({})
    draft.type.value = 'expense'
    expect(draft.changes()).toEqual({ categoryId: other })
    draft.category.value = ''
    draft.preset.value = transit
    draft.title.value = 'New title'
    draft.title.value = 'Lunch'
    expect(draft.category.value).toBe('')
    expect(draft.changes()).toEqual({ categoryId: undefined })
    draft.reset()
    expect(draft.category.value).toBe(food)
  })

  it('既存の分類済み・未分類の両方をフォームを開いた時に維持する', () => {
    useItemsStore().items = [createExpenseItem({ title: 'Lunch', categoryId: food })]
    const categorized = form(createExpenseItem({ title: 'Lunch', categoryId: other }))
    expect(categorized.category.value).toBe(other)
    expect(categorized.changes()).toEqual({})
    const uncategorized = form(createExpenseItem({ title: 'Lunch' }))
    expect(uncategorized.category.value).toBe('')
    expect(uncategorized.changes()).toEqual({})
    const converted = form(createItem({ title: 'Lunch' }))
    converted.type.value = 'expense'
    expect(converted.changes()).toEqual({ categoryId: food })
  })
})

describe('カテゴリ別集計', () => {
  it('月末・年末の直前と直後は別期間に一度ずつ入り、完了状態によらず既存合計と一致する', () => {
    useSettingsStore().dateChangeLine = 4
    const items = useItemsStore()
    const at = (date: string) => new Date(date)
    items.items = [
      createExpenseItem({ categoryId: other, amount: 800, scheduled_at: at('2027-01-01T03:59:59.999'), is_completed: false }),
      createExpenseItem({ amount: 200, scheduled_at: at('2026-12-01T04:00:00'), is_completed: true }),
      createExpenseItem({ amount: 900, scheduled_at: at('2027-01-01T04:00:00') }),
      createExpenseItem({ amount: 300, scheduled_at: at('2026-12-01T03:59:59.999') }),
      createIncomeItem({ amount: 700, scheduled_at: at('2026-12-31T12:00:00') }),
    ]
    const stats = useStatistics()
    const december = items.getItemsByMonth('2026-12')
    const byId = useExpenseCategoriesStore().byId
    const groups = groupExpenseCategories(december, byId)
    expect(groups.map(group => [group.categoryId, group.amount])).toEqual([[other, 800], [undefined, 200]])
    expect(stats.calculateMonthlySummary(december, '2026-12').expense).toBe(1000)
    expect(stats.calculateDailyTotals(december, '2026-12').expenses.reduce((a, b) => a + b)).toBe(1000)
    expect(stats.calculateYearlySummary(items.getItemsByYear('2026'), '2026').expense).toBe(1300)
    expect(stats.calculateYearlySummary(items.getItemsByYear('2027'), '2027').expense).toBe(900)
  })

  it('空の集計と未分類の検索を安全に処理する', () => {
    expect(groupExpenseCategories([createIncomeItem()], useExpenseCategoriesStore().byId)).toEqual([])
    expect(matchesCategory(createExpenseItem(), undefined)).toBe(true)
    expect(matchesCategory(createExpenseItem({ categoryId: other }), undefined)).toBe(false)
    expect(matchesCategory(createItem(), undefined)).toBe(false)
  })
})
