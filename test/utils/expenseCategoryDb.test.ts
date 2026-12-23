import 'fake-indexeddb/auto'
import { IDBObjectStore } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Preset } from '~/types/item'
import { addItem, addPreset, closeDB, deleteDB, getAllItems, getAllPresets, getExpenseCategories, updateItem, updatePreset } from '~/utils/db'
import { bulkCategorizeExpenses, deleteExpenseCategory, getBulkCategoryTargets, getCategoryReferences, moveExpenseCategory } from '~/utils/expenseCategoryDb'
import { defaultExpenseCategories } from '~/utils/expenseCategories'
import { createExpenseItem, createIncomeItem, createItem } from '../helpers/factories'

vi.unmock('~/utils/db')

const food = 'expense-food'
const other = 'expense-other'
const preset: Preset = {
  id: 'preset', type: 'expense', categoryId: food, title: 'Lunch',
  schedule_mode: 'datetime', time: '12:00', amount: 750, notes: 'Memo', created_at: new Date('2026-12-01T00:00:00Z'),
}

afterEach(async () => {
  vi.restoreAllMocks()
  await deleteDB()
})

describe('支出カテゴリのDB操作', () => {
  it('カテゴリの並び順と空の状態を保存し、全データ削除後は初期化する', async () => {
    await moveExpenseCategory(food, 1)
    expect((await getExpenseCategories()).slice(0, 2).map(row => row.id)).toEqual(['expense-transport', food])
    closeDB()
    expect((await getExpenseCategories()).slice(0, 2).map(row => row.id)).toEqual(['expense-transport', food])

    for (const category of await getExpenseCategories()) {
      await deleteExpenseCategory(category.id, undefined, { itemIds: [], presetIds: [] })
    }
    closeDB()
    expect(await getExpenseCategories()).toEqual([])
    await deleteDB()
    expect(await getExpenseCategories()).toEqual(defaultExpenseCategories)
  })

  it('移行は割り当てだけを書き換え、後続の編集で古い参照が復活しない', async () => {
    const item = createExpenseItem({ id: 'lunch', categoryId: food, is_completed: true, notes: 'Keep' })
    await addItem(item)
    await addPreset(preset)
    await deleteExpenseCategory(food, other, await getCategoryReferences(food))

    expect(await getAllItems()).toEqual([{ ...item, categoryId: other }])
    expect(await getAllPresets()).toEqual([{ ...preset, categoryId: other }])
    await expect(updateItem(item.id, { notes: 'Changed' })).resolves.toMatchObject({ categoryId: other })
    await expect(updatePreset(preset.id, { notes: 'Changed' })).resolves.toMatchObject({ categoryId: other })
    await expect(updateItem(item.id, { categoryId: food })).rejects.toThrow()
    await expect(updatePreset(preset.id, { categoryId: food })).rejects.toThrow()

    await deleteExpenseCategory(other, undefined, await getCategoryReferences(other))
    expect((await getAllItems())[0]!.categoryId).toBeUndefined()
    expect((await getAllPresets())[0]!.categoryId).toBeUndefined()
  })

  it('非支出として保存するとカテゴリを解除する', async () => {
    const item = createExpenseItem({ id: 'lunch', categoryId: food })
    await addItem(item)
    await addPreset(preset)
    await updateItem(item.id, { type: 'todo' })
    await updatePreset(preset.id, { type: 'income' })
    expect((await getAllItems())[0]).toMatchObject({ type: 'todo' })
    expect((await getAllPresets())[0]).toMatchObject({ type: 'income' })
    expect((await getAllItems())[0]!.categoryId).toBeUndefined()
    expect((await getAllPresets())[0]!.categoryId).toBeUndefined()
  })

  it('移行途中の保存失敗はアイテム・プリセット・カテゴリをすべて元に戻す', async () => {
    const item = createExpenseItem({ id: 'lunch', categoryId: food })
    await addItem(item)
    await addPreset(preset)
    const references = await getCategoryReferences(food)
    const put = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'presets') throw new DOMException('test', 'QuotaExceededError')
      return put.apply(this, args)
    })
    await expect(deleteExpenseCategory(food, other, references)).rejects.toThrow()
    expect(await getAllItems()).toEqual([item])
    expect(await getAllPresets()).toEqual([preset])
    expect(await getExpenseCategories()).toEqual(defaultExpenseCategories)
  })

  it('一括分類は完全一致の支出だけを処理し、確認以降の対象変更を検知する', async () => {
    const bare = createExpenseItem({ id: 'bare', title: 'Lunch', is_completed: true, amount: 876 })
    const classified = createExpenseItem({ id: 'classified', title: 'Lunch', categoryId: food })
    const unchanged = [
      createExpenseItem({ id: 'other', title: 'Lunch', categoryId: other }),
      createExpenseItem({ id: 'lowercase', title: 'lunch' }),
      createIncomeItem({ id: 'income', title: 'Lunch' }),
      createItem({ id: 'todo', title: 'Lunch' }),
    ]
    for (const item of [bare, classified, ...unchanged]) await addItem(item)
    expect(getBulkCategoryTargets(await getAllItems(), 'Lunch', other, false).map(item => item.id)).toEqual([bare.id])
    await expect(bulkCategorizeExpenses('Lunch', other, true, [bare.id])).rejects.toThrow()
    expect((await getAllItems()).find(item => item.id === bare.id)).toEqual(bare)

    await expect(bulkCategorizeExpenses('Lunch', other, false, [bare.id])).resolves.toBe(1)
    await expect(bulkCategorizeExpenses('Lunch', other, true, [classified.id])).resolves.toBe(1)
    expect(await getAllItems()).toEqual(expect.arrayContaining([
      ...unchanged,
      { ...bare, categoryId: other },
      { ...classified, categoryId: other },
    ]))
  })

  it('一括分類の書き込みが途中で失敗した場合は全件を元に戻す', async () => {
    const records = [createExpenseItem({ id: 'a', title: 'Lunch' }), createExpenseItem({ id: 'b', title: 'Lunch' })]
    for (const row of records) await addItem(row)
    const put = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'items' && args[0].id === 'b') throw new DOMException('test', 'QuotaExceededError')
      return put.apply(this, args)
    })
    await expect(bulkCategorizeExpenses('Lunch', food, false, ['a', 'b'])).rejects.toThrow()
    expect(await getAllItems()).toEqual(records)
  })
})
