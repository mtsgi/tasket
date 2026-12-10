import type { ExpenseCategory, Item } from '~/types/item'
import { commitTransaction, getDB } from '~/utils/db'
import { ExpenseCategoryError, sortCategories } from '~/utils/expenseCategories'

type CategoryDefinition = Pick<ExpenseCategory, 'name' | 'color' | 'icon' | 'defaultName'>

function missingCategory(): never {
  throw new ExpenseCategoryError('選択した支出カテゴリが見つかりません')
}

function changedTargets(): never {
  throw new ExpenseCategoryError('対象のデータが変更されました。件数を確認してやり直してください')
}

export async function saveExpenseCategory(id: string, definition: CategoryDefinition, create: boolean) {
  const db = await getDB()
  const tx = db.transaction('expenseCategories', 'readwrite')
  await commitTransaction(tx, async () => {
    const categories = tx.store
    if (create) {
      const existing = await categories.getAll()
      const order = Math.max(-1, ...existing.map(category => category.order)) + 1
      await categories.add({ ...definition, id, order })
      return
    }
    const category = await categories.get(id)
    if (!category) return missingCategory()
    await categories.put({ ...category, ...definition })
  })
}

export async function moveExpenseCategory(id: string, offset: -1 | 1) {
  const db = await getDB()
  const tx = db.transaction('expenseCategories', 'readwrite')
  await commitTransaction(tx, async () => {
    const categories = sortCategories(await tx.store.getAll())
    const index = categories.findIndex(category => category.id === id)
    if (index === -1) return missingCategory()
    const [category] = categories.splice(index, 1)
    const nextIndex = index + offset
    if (!category || nextIndex < 0 || nextIndex > categories.length) return
    categories.splice(nextIndex, 0, category)
    await Promise.all(categories.map((entry, order) => tx.store.put({ ...entry, order })))
  })
}

export interface CategoryReferences {
  itemIds: string[]
  presetIds: string[]
}

export async function getCategoryReferences(id: string): Promise<CategoryReferences> {
  const db = await getDB()
  const tx = db.transaction(['items', 'presets'], 'readonly')
  const [items, presets] = await Promise.all([tx.objectStore('items').getAll(), tx.objectStore('presets').getAll(), tx.done])
  return {
    itemIds: items.filter(item => item.categoryId === id).map(item => item.id),
    presetIds: presets.filter(preset => preset.categoryId === id).map(preset => preset.id),
  }
}

function sameIds<T extends { id: string }>(records: T[], ids: string[]) {
  const expected = new Set(ids)
  return records.length === expected.size && records.every(record => expected.has(record.id))
}

export async function deleteExpenseCategory(id: string, destination: string | undefined, expected: CategoryReferences) {
  const db = await getDB()
  const tx = db.transaction(['expenseCategories', 'items', 'presets'], 'readwrite')
  await commitTransaction(tx, async () => {
    const categories = tx.objectStore('expenseCategories')
    const items = tx.objectStore('items')
    const presets = tx.objectStore('presets')
    const [source, target, itemRows, presetRows] = await Promise.all([
      categories.get(id),
      destination ? categories.get(destination) : undefined,
      items.getAll(),
      presets.getAll(),
    ])
    if (!source || (destination && (!target || destination === id))) return missingCategory()

    const relatedItems = itemRows.filter(item => item.categoryId === id)
    const relatedPresets = presetRows.filter(preset => preset.categoryId === id)
    if (!sameIds(relatedItems, expected.itemIds) || !sameIds(relatedPresets, expected.presetIds)) return changedTargets()

    for (const item of relatedItems) await items.put(assignCategory(item, destination))
    for (const preset of relatedPresets) await presets.put(assignCategory(preset, destination))
    await categories.delete(id)
  })
}

export function assignCategory<T extends { categoryId?: string, type: string }>(record: T, id?: string): T {
  const updated = { ...record }
  if (id && record.type === 'expense') updated.categoryId = id
  else delete updated.categoryId
  return updated
}

export function getBulkCategoryTargets(items: Item[], title: string, destination: string, overwrite: boolean): Item[] {
  return items.filter(item => item.type === 'expense' && item.title === title && item.categoryId !== destination && (overwrite || !item.categoryId))
}

export async function bulkCategorizeExpenses(title: string, destination: string, overwrite: boolean, expectedIds: string[]) {
  const db = await getDB()
  const tx = db.transaction(['items', 'expenseCategories'], 'readwrite')
  return commitTransaction(tx, async () => {
    const items = tx.objectStore('items')
    const [category, rows] = await Promise.all([
      tx.objectStore('expenseCategories').get(destination),
      items.index('by-type').getAll('expense'),
    ])
    if (!category) return missingCategory()
    const targets = getBulkCategoryTargets(rows, title, destination, overwrite)
    if (!sameIds(targets, expectedIds)) return changedTargets()
    for (const item of targets) await items.put(assignCategory(item, destination))
    return targets.length
  })
}
