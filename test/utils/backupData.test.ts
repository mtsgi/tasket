import 'fake-indexeddb/auto'
import { IDBObjectStore } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BackupData } from '~/types/cloudBackup'
import { applyBackupData, BackupCategoryConflictError, createBackupData, getBackupCategoryConflicts, prepareBackupData } from '~/utils/backupData'
import { addItem, addPreset, closeDB, deleteDB, getAllItems, getAllPresets, getExpenseCategories } from '~/utils/db'
import { defaultExpenseCategories } from '~/utils/expenseCategories'
import { moveExpenseCategory, saveExpenseCategory } from '~/utils/expenseCategoryDb'
import { createExpenseItem } from '../helpers/factories'

vi.unmock('~/utils/db')

const date = new Date('2026-12-01T00:00:00Z')
const food = 'expense-food'
const other = 'expense-other'
const item = createExpenseItem({ id: 'import-item', categoryId: food, scheduled_at: date, created_at: date })
const preset = {
  id: 'import-preset', type: 'expense' as const, categoryId: food, title: 'Lunch',
  time: '12:00', amount: 500, notes: '', created_at: date,
}

function fixture(overrides: Partial<BackupData> = {}): BackupData {
  return {
    version: 10,
    exportedAt: date.toISOString(),
    items: [{ ...item, scheduled_at: date.toISOString(), created_at: date.toISOString(), executed_at: null }],
    presets: [{ ...preset, created_at: date.toISOString() }],
    expenseCategories: defaultExpenseCategories,
    ...overrides,
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await deleteDB()
})

describe('JSONとクラウド共通のバックアップ形式', () => {
  it('空の端末にJSONからカテゴリ定義・順序とプリセット本体を復元する', async () => {
    await addItem(item)
    await addPreset(preset)
    await moveExpenseCategory(food, 1)
    const source = await createBackupData()
    await deleteDB()
    await applyBackupData(prepareBackupData(JSON.parse(JSON.stringify(source))), 'merge')

    expect(await getAllItems()).toEqual([item])
    expect(await getAllPresets()).toEqual([preset])
    expect(await getExpenseCategories()).toEqual(source.expenseCategories)
  })

  it.each(['merge', 'replace'] as const)('空のカテゴリ一覧を %s で復元し、起動時に再登録しない', async (mode) => {
    await applyBackupData(prepareBackupData(fixture({ items: [], presets: [], expenseCategories: [] })), mode)
    closeDB()
    expect(await getExpenseCategories()).toEqual([])
  })

  it('プリセットのない旧形式のJSONは既存のプリセット・カテゴリに触れず追加する', async () => {
    await addPreset(preset)
    const { items, exportedAt } = fixture()
    await applyBackupData(prepareBackupData({ version: 9, items, exportedAt }), 'merge')
    expect(await getAllPresets()).toEqual([preset])
    expect(await getExpenseCategories()).toEqual(defaultExpenseCategories)
    expect((await getAllItems())[0]!.categoryId).toBeUndefined()
  })

  it('衝突ごとに別カテゴリ追加と定義更新を選び、既存の割り当てを使い続ける', async () => {
    const local = createExpenseItem({ id: 'local-food', categoryId: food })
    await addItem(local)
    await addItem(createExpenseItem({ id: 'local-other', categoryId: other }))
    const definitions = defaultExpenseCategories.filter(category => [food, other].includes(category.id))
      .map(category => ({ ...category, name: 'Imported ' + category.id, defaultName: undefined }))
    const data = prepareBackupData(fixture({ expenseCategories: definitions }))
    const conflicts = await getBackupCategoryConflicts(data)
    expect(conflicts).toHaveLength(2)
    const resolutions = conflicts.map(conflict => ({
      ...conflict,
      choice: (conflict.incoming.id === food ? 'copy' : 'overwrite') as 'copy' | 'overwrite',
    }))
    await applyBackupData(data, 'merge', resolutions)

    const catalog = await getExpenseCategories()
    const copy = catalog.at(-1)!
    expect(copy).toMatchObject({ name: 'Imported ' + food, order: 8 })
    expect(copy.id).not.toBe(food)
    expect(catalog.find(category => category.id === food)).toEqual(defaultExpenseCategories[0])
    expect(catalog.find(category => category.id === other)).toMatchObject({ name: 'Imported ' + other, order: 7 })
    expect(await getAllItems()).toEqual(expect.arrayContaining([
      local, expect.objectContaining({ id: 'local-other', categoryId: other }), { ...item, categoryId: copy.id },
    ]))
    expect(await getAllPresets()).toEqual([{ ...preset, categoryId: copy.id }])
  })

  it('確認後に定義が変わった場合は再確認を要求し、何も書き込まない', async () => {
    await addItem(createExpenseItem({ id: 'local', categoryId: food }))
    const incoming = prepareBackupData(fixture({
      expenseCategories: defaultExpenseCategories.map(category => category.id === food
        ? { ...category, name: 'Incoming', defaultName: undefined }
        : category),
    }))
    const [conflict] = await getBackupCategoryConflicts(incoming)
    await saveExpenseCategory(food, { name: 'New local name', color: '#123456', icon: 'mdi:food', defaultName: undefined }, false)
    await expect(applyBackupData(incoming, 'merge', [{ ...conflict!, choice: 'overwrite' }])).rejects.toThrow(BackupCategoryConflictError)
    expect(await getAllItems()).toEqual([expect.objectContaining({ id: 'local', categoryId: food })])
    expect(await getAllPresets()).toEqual([])
  })

  it('無効なカテゴリ参照のバックアップを事前に拒否する', () => {
    expect(() => prepareBackupData(fixture({ expenseCategories: [] }))).toThrow('バックアップに支出カテゴリの参照先がありません')
  })

  it('JSONのアイテムIDが競合した場合に定義と既存データを保護する', async () => {
    await addItem(item)
    const definitions = defaultExpenseCategories.map(category => category.id === food
      ? { ...category, name: 'Updated', defaultName: undefined }
      : category)
    const backup = prepareBackupData(fixture({ expenseCategories: definitions }))
    const conflicts = await getBackupCategoryConflicts(backup)
    await expect(applyBackupData(backup, 'merge', conflicts.map(conflict => ({ ...conflict, choice: 'overwrite' })))).rejects.toThrow()
    expect(await getAllItems()).toEqual([item])
    expect(await getExpenseCategories()).toEqual(defaultExpenseCategories)
    expect(await getAllPresets()).toEqual([])
  })

  it('クラウド復元で消去後に失敗しても既存の支出・カテゴリ・プリセットを保護する', async () => {
    await addItem(item)
    await addPreset(preset)
    const put = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'appSettings') throw new DOMException('test', 'QuotaExceededError')
      return put.apply(this, args)
    })
    const backup = prepareBackupData(fixture({
      items: [],
      presets: [],
      expenseCategories: [],
      appSettings: [{ id: 'app-settings', updated_at: date.toISOString() } as NonNullable<BackupData['appSettings']>[number]],
    }))
    await expect(applyBackupData(backup, 'replace')).rejects.toThrow()
    expect(await getAllItems()).toEqual([item])
    expect(await getAllPresets()).toEqual([preset])
    expect(await getExpenseCategories()).toEqual(defaultExpenseCategories)
  })
})
