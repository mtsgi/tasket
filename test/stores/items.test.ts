/**
 * items ストアのユニットテスト
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useItemsStore } from '~/stores/items'
import { createItem, createExpenseItem, createIncomeItem, createMealItem, resetIdCounter } from '../helpers/factories'

// uuid のモック
vi.mock('uuid', () => ({
  v4: vi.fn(() => 'mock-uuid-1'),
}))

// settings ストアのモック
vi.mock('~/stores/settings', () => ({
  useSettingsStore: vi.fn(() => ({
    dateChangeLine: 0,
  })),
}))

describe('useItemsStore', () => {
  beforeEach(async () => {
    setActivePinia(createPinia())
    resetIdCounter()
    vi.clearAllMocks()
  })

  describe('初期状態', () => {
    it('初期状態が正しい', () => {
      const store = useItemsStore()
      expect(store.items).toEqual([])
      expect(store.isLoading).toBe(false)
      expect(store.error).toBeNull()
    })
  })

  describe('getters', () => {
    describe('getItemsByDate', () => {
      it('指定日のアイテムを時刻順で返す', () => {
        const store = useItemsStore()
        store.items = [
          createItem({ scheduled_at: new Date('2025-12-15T14:00:00') }),
          createItem({ scheduled_at: new Date('2025-12-15T09:00:00') }),
          createItem({ scheduled_at: new Date('2025-12-16T10:00:00') }), // 別の日
        ]

        const result = store.getItemsByDate('2025-12-15')
        expect(result).toHaveLength(2)
        // 時刻順ソート確認
        expect(new Date(result[0]!.scheduled_at).getHours()).toBe(9)
        expect(new Date(result[1]!.scheduled_at).getHours()).toBe(14)
      })
    })

    describe('getItemsByMonth', () => {
      it('指定月のアイテムを返す', () => {
        const store = useItemsStore()
        store.items = [
          createItem({ scheduled_at: new Date('2025-12-01T10:00:00') }),
          createItem({ scheduled_at: new Date('2025-12-31T10:00:00') }),
          createItem({ scheduled_at: new Date('2025-11-30T10:00:00') }), // 前月
        ]

        const result = store.getItemsByMonth('2025-12')
        expect(result).toHaveLength(2)
      })
    })

    describe('getItemsByYear', () => {
      it('指定年のアイテムを返す', () => {
        const store = useItemsStore()
        store.items = [
          createItem({ scheduled_at: new Date('2025-01-01T10:00:00') }),
          createItem({ scheduled_at: new Date('2025-12-31T10:00:00') }),
          createItem({ scheduled_at: new Date('2024-12-31T10:00:00') }), // 前年
        ]

        const result = store.getItemsByYear('2025')
        expect(result).toHaveLength(2)
      })
    })

    describe('searchItems', () => {
      it('タイトルでキーワード検索する', () => {
        const store = useItemsStore()
        store.items = [
          createItem({ title: '昼食代' }),
          createItem({ title: '交通費' }),
          createItem({ title: '昼食のデザート' }),
        ]

        const result = store.searchItems('昼食')
        expect(result).toHaveLength(2)
      })

      it('備考でも検索する', () => {
        const store = useItemsStore()
        store.items = [
          createItem({ title: 'タスク', notes: '会議メモ' }),
          createItem({ title: '別のタスク', notes: '' }),
        ]

        const result = store.searchItems('メモ')
        expect(result).toHaveLength(1)
      })

      it('タイプフィルタで絞り込む', () => {
        const store = useItemsStore()
        store.items = [
          createExpenseItem({ title: '食費' }),
          createIncomeItem({ title: '食費返金' }),
        ]

        const result = store.searchItems('食費', 'expense')
        expect(result).toHaveLength(1)
        expect(result[0]!.type).toBe('expense')
      })
    })

    describe('getTotalCaloriesByDate', () => {
      it('指定日の摂取カロリー合計を計算する', () => {
        const store = useItemsStore()
        store.items = [
          createMealItem({ scheduled_at: new Date('2025-12-15T08:00:00') }, { calories: 400 }),
          createMealItem({ scheduled_at: new Date('2025-12-15T12:00:00') }, { calories: 600 }),
          createMealItem({ scheduled_at: new Date('2025-12-16T08:00:00') }, { calories: 300 }), // 別の日
        ]

        const result = store.getTotalCaloriesByDate('2025-12-15')
        expect(result).toBe(1000)
      })
    })

    describe('getMealItemsByDate', () => {
      it('指定日の食事ログ付きアイテムを返す', () => {
        const store = useItemsStore()
        store.items = [
          createMealItem({ scheduled_at: new Date('2025-12-15T12:00:00') }),
          createItem({ scheduled_at: new Date('2025-12-15T10:00:00') }), // 食事ログなし
        ]

        const result = store.getMealItemsByDate('2025-12-15')
        expect(result).toHaveLength(1)
        expect(result[0]!.mealLog).toBeDefined()
      })
    })
  })

  describe('actions', () => {
    describe('fetchItems', () => {
      it('DBからアイテムを取得してstateに設定する', async () => {
        const { getAllItems } = await import('~/utils/db')
        const mockItems = [createItem(), createExpenseItem()]
        vi.mocked(getAllItems).mockResolvedValue(mockItems)

        const store = useItemsStore()
        await store.fetchItems()

        expect(store.items).toEqual(mockItems)
        expect(store.isLoading).toBe(false)
        expect(store.error).toBeNull()
      })

      it('エラー時にerrorを設定する', async () => {
        const { getAllItems } = await import('~/utils/db')
        vi.mocked(getAllItems).mockRejectedValue(new Error('DB Error'))

        const store = useItemsStore()
        await store.fetchItems()

        expect(store.error).toBe('DB Error')
        expect(store.isLoading).toBe(false)
      })
    })

    describe('createItem', () => {
      it('新しいアイテムを作成してstateに追加する', async () => {
        const { addItem } = await import('~/utils/db')

        const store = useItemsStore()
        const newItem = await store.createItem({
          title: '新しいタスク',
          amount: 0,
          type: 'todo',
          scheduled_at: new Date('2025-12-15T10:00:00'),
        })

        expect(addItem).toHaveBeenCalledOnce()
        expect(newItem.title).toBe('新しいタスク')
        expect(newItem.id).toBe('mock-uuid-1')
        expect(store.items).toHaveLength(1)
      })
    })

    describe('updateItemById', () => {
      it('アイテムを更新する', async () => {
        const { updateItem } = await import('~/utils/db')

        const store = useItemsStore()
        const item = createItem({ id: 'item-1', title: '古いタイトル' })
        store.items = [item]
        vi.mocked(updateItem).mockResolvedValueOnce({ ...item, title: '新しいタイトル' })

        const result = await store.updateItemById('item-1', { title: '新しいタイトル' })

        expect(updateItem).toHaveBeenCalledOnce()
        expect(result!.title).toBe('新しいタイトル')
        expect(store.items[0]!.title).toBe('新しいタイトル')
      })

      it('存在しないIDの場合nullを返す', async () => {
        const store = useItemsStore()
        store.items = [createItem({ id: 'item-1' })]

        const result = await store.updateItemById('non-existent', { title: '更新' })
        expect(result).toBeNull()
      })
    })

    describe('toggleComplete', () => {
      it('完了状態を切り替える', async () => {
        const store = useItemsStore()
        const { toggleItemCompleteInDB } = await import('~/utils/db')
        const item = createItem({ id: 'item-1', is_completed: false })
        store.items = [item]
        vi.mocked(toggleItemCompleteInDB)
          .mockResolvedValueOnce({ ...item, is_completed: true })
          .mockResolvedValueOnce({ ...item, is_completed: false })

        await store.toggleComplete('item-1')
        expect(toggleItemCompleteInDB).toHaveBeenCalledWith('item-1')
        expect(store.items[0]!.is_completed).toBe(true)

        await store.toggleComplete('item-1')
        expect(store.items[0]!.is_completed).toBe(false)
      })
    })

    describe('toggleImportant', () => {
      it('重要フラグを切り替える', async () => {
        const store = useItemsStore()
        const { toggleItemImportantInDB } = await import('~/utils/db')
        const item = createItem({ id: 'item-1', is_important: false })
        store.items = [item]
        vi.mocked(toggleItemImportantInDB).mockResolvedValueOnce({ ...item, is_important: true })

        await store.toggleImportant('item-1')
        expect(toggleItemImportantInDB).toHaveBeenCalledWith('item-1')
        expect(store.items[0]!.is_important).toBe(true)
      })
    })

    describe('deleteItemById', () => {
      it('アイテムを削除する', async () => {
        const { deleteItem } = await import('~/utils/db')

        const store = useItemsStore()
        store.items = [createItem({ id: 'item-1' }), createItem({ id: 'item-2' })]

        await store.deleteItemById('item-1')

        expect(deleteItem).toHaveBeenCalledWith('item-1')
        expect(store.items).toHaveLength(1)
        expect(store.items[0]!.id).toBe('item-2')
      })
    })

    describe('fetchItems 重複排除と世代管理', () => {
      it('同時呼び出し時は in-flight Promise を共有し DB 取得を 1 回に集約する', async () => {
        const { getAllItems } = await import('~/utils/db')
        let resolveFetch!: (items: ReturnType<typeof createItem>[]) => void
        vi.mocked(getAllItems).mockImplementationOnce(() => new Promise((resolve) => {
          resolveFetch = resolve
        }))

        const store = useItemsStore()
        const p1 = store.fetchItems()
        const p2 = store.fetchItems()
        const fetched = [createItem({ id: 'shared-1' })]
        resolveFetch(fetched)
        await Promise.all([p1, p2])

        expect(getAllItems).toHaveBeenCalledTimes(1)
        expect(store.items).toEqual(fetched)

        // 完了後の再呼び出しは新たに取得する
        vi.mocked(getAllItems).mockResolvedValueOnce([createItem({ id: 'shared-2' })])
        await store.fetchItems()
        expect(getAllItems).toHaveBeenCalledTimes(2)
        expect(store.items[0]!.id).toBe('shared-2')
      })

      it('復元・インポート前の in-flight 取得結果が force 再取得後のストアを上書きしない', async () => {
        const { getAllItems } = await import('~/utils/db')
        let resolveStale!: (items: ReturnType<typeof createItem>[]) => void
        vi.mocked(getAllItems)
          .mockImplementationOnce(() => new Promise((resolve) => {
            resolveStale = resolve
          }))
          .mockResolvedValueOnce([createItem({ id: 'restored-item', title: '復元後' })])

        const store = useItemsStore()
        const staleFetch = store.fetchItems()
        await store.fetchItems({ force: true })
        expect(store.items[0]!.id).toBe('restored-item')

        // 古い取得が後から解決しても上書きされない
        resolveStale([createItem({ id: 'stale-item', title: '復元前' })])
        await staleFetch
        expect(store.items).toHaveLength(1)
        expect(store.items[0]!.id).toBe('restored-item')
        expect(store.isLoading).toBe(false)
      })
    })

    describe('3状態TODO（日時なし・日付のみ・日時指定）のセクション・件数・集計整合性', () => {
      it('getDailyItemSections が時刻未定・タイムライン・予定なし完了に重複なく分離し、未完了日時なしを含めない', async () => {
        const { createUnscheduledTodo, createDateOnlyTodo, createDateTimeTodo } = await import('../helpers/factories')
        const store = useItemsStore()
        store.items = [
          createUnscheduledTodo({ id: 'u-pending', is_completed: false }),
          createUnscheduledTodo({ id: 'u-done', is_completed: true, executed_at: new Date('2025-12-15T19:00:00') }),
          createDateOnlyTodo({ id: 'd-only', scheduled_date: '2025-12-15' }),
          createDateTimeTodo({ id: 'dt-1', scheduled_at: new Date('2025-12-15T10:00:00') }),
          createExpenseItem({ id: 'exp-1', scheduled_at: new Date('2025-12-15T12:00:00') }),
        ]

        expect(store.unscheduledPendingTodoCount).toBe(1)
        expect(store.allTodos).toHaveLength(4)

        const sections = store.getDailyItemSections('2025-12-15')
        expect(sections.dateOnlyTodos.map(i => i.id)).toEqual(['d-only'])
        expect(sections.timelineItems.map(i => i.id)).toEqual(['dt-1', 'exp-1'])
        expect(sections.completedUnscheduledTodos.map(i => i.id)).toEqual(['u-done'])

        // 日次・月次・年次の一致（二重集計なし・未完了日時なしは除外）
        const dayIds = store.getItemsByDate('2025-12-15').map(i => i.id).sort()
        const monthIds = store.getItemsByMonth('2025-12').map(i => i.id).sort()
        const yearIds = store.getItemsByYear('2025').map(i => i.id).sort()
        expect(dayIds).toEqual(['d-only', 'dt-1', 'exp-1', 'u-done'])
        expect(monthIds).toEqual(dayIds)
        expect(yearIds).toEqual(dayIds)
      })

      it('日付変更線（dateChangeLine）の変更で日次・月次・年次の集計日が正しく再計算される', async () => {
        const { useSettingsStore } = await import('~/stores/settings')
        const { createUnscheduledTodo, createDateOnlyTodo, createDateTimeTodo } = await import('../helpers/factories')
        const mockSettings = { dateChangeLine: 0 }
        vi.mocked(useSettingsStore).mockReturnValue(mockSettings as ReturnType<typeof useSettingsStore>)

        const store = useItemsStore()
        store.items = [
          createDateTimeTodo({ id: 'late-dt', scheduled_at: new Date(2026, 0, 1, 2, 0) }),
          createUnscheduledTodo({ id: 'late-none-done', is_completed: true, executed_at: new Date(2026, 0, 1, 3, 0) }),
          createDateOnlyTodo({ id: 'fixed-date', scheduled_date: '2026-01-01' }),
        ]

        // 変更線 0 時: 3 件とも 2026-01-01 / 2026-01 / 2026
        expect(store.getItemsByDate('2026-01-01').map(i => i.id).sort()).toEqual(['fixed-date', 'late-dt', 'late-none-done'])
        expect(store.getItemsByYear('2025')).toHaveLength(0)

        // 変更線 4 時に変更 -> datetime と none 完了は 2025-12-31 に移動し、date-only は 2026-01-01 に残る
        mockSettings.dateChangeLine = 4
        // items 参照を差し替えて Pinia getter を再評価させる
        store.items = [...store.items]
        expect(store.getItemsByDate('2025-12-31').map(i => i.id).sort()).toEqual(['late-dt', 'late-none-done'])
        expect(store.getItemsByDate('2026-01-01').map(i => i.id)).toEqual(['fixed-date'])
        expect(store.getItemsByMonth('2025-12')).toHaveLength(2)
        expect(store.getItemsByYear('2025')).toHaveLength(2)
        expect(store.getItemsByYear('2026')).toHaveLength(1)
      })
    })

    describe('表記揺れ修正ツール（getUniqueItemTitlesByScope / bulkRenameTitles）', () => {
      it('getUniqueItemTitlesByScope が対象種別ごとの一意タイトルを頻度順で返す', () => {
        const store = useItemsStore()
        store.items = [
          createExpenseItem({ id: 'e1', title: 'コンビニ', scheduled_at: new Date('2025-12-10T10:00:00') }),
          createExpenseItem({ id: 'e2', title: 'コンビニ', scheduled_at: new Date('2025-12-11T10:00:00') }),
          createExpenseItem({ id: 'e3', title: 'カフェ', scheduled_at: new Date('2025-12-12T10:00:00') }),
          createItem({ id: 't1', title: '読書', scheduled_at: new Date('2025-12-13T10:00:00') }),
          createIncomeItem({ id: 'i1', title: '給与', scheduled_at: new Date('2025-12-14T10:00:00') }),
        ]

        expect(store.getUniqueItemTitlesByScope('all')).toEqual(['コンビニ', '給与', '読書', 'カフェ'])
        expect(store.getUniqueItemTitlesByScope('expense')).toEqual(['コンビニ', 'カフェ'])
        expect(store.getUniqueItemTitlesByScope('todo')).toEqual(['読書'])
        expect(store.getUniqueItemTitlesByScope('income')).toEqual(['給与'])
      })

      it('bulkRenameTitles が DB 更新結果をローカルストアへ即時同期する', async () => {
        const { bulkRenameItemTitlesInDB } = await import('~/utils/db')
        const store = useItemsStore()
        const original = createExpenseItem({ id: 'e1', title: 'こーひー', amount: 500, categoryId: 'expense-food' })
        const keep = createItem({ id: 't1', title: 'こーひー' })
        store.items = [original, keep]

        const updated = { ...original, title: 'コーヒー' }
        vi.mocked(bulkRenameItemTitlesInDB).mockResolvedValueOnce({
          updatedCount: 1,
          sourceTitle: 'こーひー',
          targetTitle: 'コーヒー',
          scope: 'expense',
          updatedItems: [updated],
        })

        const result = await store.bulkRenameTitles({
          sourceTitle: 'こーひー',
          targetTitle: 'コーヒー',
          scope: 'expense',
          expectedIds: ['e1'],
        })

        expect(bulkRenameItemTitlesInDB).toHaveBeenCalledWith({
          sourceTitle: 'こーひー',
          targetTitle: 'コーヒー',
          scope: 'expense',
          expectedIds: ['e1'],
        })
        expect(result.updatedCount).toBe(1)
        expect(store.items.find(i => i.id === 'e1')?.title).toBe('コーヒー')
        expect(store.items.find(i => i.id === 'e1')?.categoryId).toBe('expense-food')
        expect(store.items.find(i => i.id === 't1')?.title).toBe('こーひー')
      })
    })
  })
})
