/**
 * 表記揺れ修正ツール（bulkRenameItemTitlesInDB）の IndexedDB 単一トランザクション実DBテスト
 * - 全アイテム種別・3予定状態（none / date / datetime）・食事ログ・カテゴリ・写真・備考等の完全保持
 * - 確認時点スナップショット照合（競合検知）と途中失敗時の完全ロールバック検証
 * - 支出ランキングおよび支出カテゴリ自動補完との整合性検証
 */
import 'fake-indexeddb/auto'
import { IDBObjectStore } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  addItem,
  bulkRenameItemTitlesInDB,
  deleteDB,
  getAllItems,
  getExpenseCategories,
} from '~/utils/db'
import type { TitleNormalizationError } from '~/utils/titleNormalization'
import { latestExpenseCategory } from '~/utils/expenseCategories'
import { useStatistics } from '~/composables/useStatistics'
import {
  createDateOnlyTodo,
  createDateTimeTodo,
  createExpenseItem,
  createIncomeItem,
  createUnscheduledTodo,
} from '../helpers/factories'

vi.unmock('~/utils/db')

afterEach(async () => {
  vi.restoreAllMocks()
  await deleteDB()
})

describe('bulkRenameItemTitlesInDB の実DBトランザクション検証', () => {
  it('日時なし/日付のみ/日時指定TODO・食事ログ・写真・支出カテゴリ・収入の既存フィールドを一切壊さずタイトルのみ一括更新する', async () => {
    const unscheduledPending = createUnscheduledTodo({
      id: 'todo-none-pending',
      title: 'こーひー',
      is_completed: false,
      is_important: true,
      notes: '豆を買う',
      photos: ['data:image/png;base64,AAA'],
    })
    const unscheduledCompleted = createUnscheduledTodo({
      id: 'todo-none-done',
      title: 'こーひー',
      is_completed: true,
      executed_at: new Date('2026-12-10T18:30:00.000Z'),
      notes: '完了済みメモ',
    })
    const dateOnlyMealTodo = createDateOnlyTodo({
      id: 'todo-date-meal',
      title: 'こーひー',
      scheduled_date: '2026-12-15',
      is_important: true,
      mealLog: {
        calories: 45,
        protein: 1.5,
        carbs: 3.2,
        fat: 2.1,
        photo: 'data:image/jpeg;base64,MEALPHOTO',
        memo: '無糖ラテ',
      },
      photos: ['data:image/jpeg;base64,ALBUM1', 'data:image/jpeg;base64,ALBUM2'],
    })
    const dateTimeTodo = createDateTimeTodo({
      id: 'todo-dt',
      title: 'こーひー',
      scheduled_at: new Date('2026-12-15T09:00:00.000Z'),
      executed_at: new Date('2026-12-15T09:15:00.000Z'),
      is_completed: true,
      notes: '朝の一杯',
    })
    const expenseWithCategory = createExpenseItem({
      id: 'exp-1',
      title: 'こーひー',
      amount: 550,
      categoryId: 'expense-food',
      scheduled_at: new Date('2026-12-15T12:00:00.000Z'),
      notes: 'カフェ利用',
    })
    const incomeItem = createIncomeItem({
      id: 'inc-1',
      title: 'こーひー',
      amount: 300,
      scheduled_at: new Date('2026-12-15T15:00:00.000Z'),
      notes: '割り勘精算',
    })
    const unrelatedItem = createExpenseItem({
      id: 'exp-other',
      title: 'ランチ',
      amount: 1200,
      categoryId: 'expense-food',
    })

    const allSeed = [
      unscheduledPending,
      unscheduledCompleted,
      dateOnlyMealTodo,
      dateTimeTodo,
      expenseWithCategory,
      incomeItem,
      unrelatedItem,
    ]
    for (const item of allSeed) {
      await addItem(item)
    }

    const expectedIds = [
      unscheduledPending.id,
      unscheduledCompleted.id,
      dateOnlyMealTodo.id,
      dateTimeTodo.id,
      expenseWithCategory.id,
      incomeItem.id,
    ]

    const result = await bulkRenameItemTitlesInDB({
      sourceTitle: 'こーひー',
      targetTitle: '  コーヒー  ',
      scope: 'all',
      expectedIds,
    })

    expect(result.updatedCount).toBe(6)
    expect(result.sourceTitle).toBe('こーひー')
    expect(result.targetTitle).toBe('コーヒー')

    const stored = await getAllItems()
    const byId = new Map(stored.map(item => [item.id, item]))

    expect(byId.get(unscheduledPending.id)).toEqual({ ...unscheduledPending, title: 'コーヒー' })
    expect(byId.get(unscheduledCompleted.id)).toEqual({ ...unscheduledCompleted, title: 'コーヒー' })
    expect(byId.get(dateOnlyMealTodo.id)).toEqual({ ...dateOnlyMealTodo, title: 'コーヒー' })
    expect(byId.get(dateTimeTodo.id)).toEqual({ ...dateTimeTodo, title: 'コーヒー' })
    expect(byId.get(expenseWithCategory.id)).toEqual({ ...expenseWithCategory, title: 'コーヒー' })
    expect(byId.get(incomeItem.id)).toEqual({ ...incomeItem, title: 'コーヒー' })
    expect(byId.get(unrelatedItem.id)).toEqual(unrelatedItem)
  })

  it('種別スコープ指定時は該当種別のみ更新し、他種別の同名アイテムを変更しない', async () => {
    const todo = createUnscheduledTodo({ id: 't1', title: 'カフェ' })
    const expense = createExpenseItem({ id: 'e1', title: 'カフェ', amount: 600, categoryId: 'expense-food' })
    const income = createIncomeItem({ id: 'i1', title: 'カフェ', amount: 200 })
    for (const item of [todo, expense, income]) await addItem(item)

    const result = await bulkRenameItemTitlesInDB({
      sourceTitle: 'カフェ',
      targetTitle: 'コーヒーショップ',
      scope: 'expense',
      expectedIds: [expense.id],
    })

    expect(result.updatedCount).toBe(1)
    const stored = await getAllItems()
    const byId = new Map(stored.map(item => [item.id, item]))
    expect(byId.get(todo.id)?.title).toBe('カフェ')
    expect(byId.get(expense.id)?.title).toBe('コーヒーショップ')
    expect(byId.get(expense.id)?.categoryId).toBe('expense-food')
    expect(byId.get(income.id)?.title).toBe('カフェ')
  })

  it('末尾空白を含むタイトルを正規タイトルへ一括修正できる', async () => {
    const trailingSpace = createExpenseItem({ id: 'e-space', title: 'コンビニ ', amount: 420 })
    const normal = createExpenseItem({ id: 'e-normal', title: 'コンビニ', amount: 580 })
    await addItem(trailingSpace)
    await addItem(normal)

    const result = await bulkRenameItemTitlesInDB({
      sourceTitle: 'コンビニ ',
      targetTitle: 'コンビニ',
      scope: 'expense',
      expectedIds: [trailingSpace.id],
    })

    expect(result.updatedCount).toBe(1)
    const stored = await getAllItems()
    expect(stored.map(item => item.title)).toEqual(['コンビニ', 'コンビニ'])
  })

  it('確認時点のスナップショットID集合（expectedIds）と不一致なら競合エラーで中断し一切更新しない', async () => {
    const a = createExpenseItem({ id: 'a', title: 'スタバ', amount: 500 })
    const b = createExpenseItem({ id: 'b', title: 'スタバ', amount: 600 })
    await addItem(a)
    await addItem(b)

    await expect(bulkRenameItemTitlesInDB({
      sourceTitle: 'スタバ',
      targetTitle: 'スターバックス',
      scope: 'expense',
      expectedIds: ['a'], // b が確認後に追加された想定
    })).rejects.toMatchObject({
      name: 'TitleNormalizationError',
      code: 'CONCURRENT_TARGETS_CHANGED',
    } satisfies Partial<TitleNormalizationError>)

    const stored = await getAllItems()
    expect(stored).toEqual(expect.arrayContaining([a, b]))
  })

  it('単一トランザクション途中で書き込み失敗した場合は全件ロールバックされ部分更新が残らない', async () => {
    const first = createExpenseItem({ id: 'tx-a', title: 'こんびに', amount: 300 })
    const second = createExpenseItem({ id: 'tx-b', title: 'こんびに', amount: 400 })
    await addItem(first)
    await addItem(second)

    const originalPut = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'items' && (args[0] as { id?: string })?.id === 'tx-b') {
        throw new DOMException('Simulated storage error', 'QuotaExceededError')
      }
      return originalPut.apply(this, args)
    })

    await expect(bulkRenameItemTitlesInDB({
      sourceTitle: 'こんびに',
      targetTitle: 'コンビニ',
      scope: 'expense',
      expectedIds: ['tx-a', 'tx-b'],
    })).rejects.toThrow()

    const stored = await getAllItems()
    expect(stored).toEqual(expect.arrayContaining([first, second]))
  })

  it('一括修正後に支出ランキングが統合され、支出カテゴリ自動補完とも整合する', async () => {
    const existingCategorized = createExpenseItem({
      id: 'exp-canon',
      title: 'スターバックス',
      amount: 600,
      categoryId: 'expense-food',
      scheduled_at: new Date('2026-12-01T10:00:00.000Z'),
    })
    const typoUncategorized = createExpenseItem({
      id: 'exp-typo',
      title: 'スタバ',
      amount: 550,
      scheduled_at: new Date('2026-12-10T10:00:00.000Z'),
    })
    await addItem(existingCategorized)
    await addItem(typoUncategorized)

    const { calculateExpenseRanking } = useStatistics()
    expect(calculateExpenseRanking(await getAllItems())).toHaveLength(2)

    await bulkRenameItemTitlesInDB({
      sourceTitle: 'スタバ',
      targetTitle: 'スターバックス',
      scope: 'expense',
      expectedIds: [typoUncategorized.id],
    })

    const updatedItems = await getAllItems()
    const ranking = calculateExpenseRanking(updatedItems)
    expect(ranking).toEqual([
      { title: 'スターバックス', totalAmount: 1150, count: 2 },
    ])

    // 未分類の最新レコードが混ざっても、有効カテゴリを持つ直近の「スターバックス」から自動補完される
    const categories = await getExpenseCategories()
    const categoryMap = new Map(categories.map(c => [c.id, c]))
    expect(
      latestExpenseCategory(updatedItems, categoryMap, 'スターバックス', new Date('2026-12-20T10:00:00.000Z')),
    ).toBe('expense-food')
  })
})
