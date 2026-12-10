/**
 * Piniaストア: アイテム管理
 * TODO、収入、支出のCRUD操作とフィルタリングを提供します。
 */
import { defineStore } from 'pinia'
import { toRaw } from 'vue'
import { v4 as uuidv4 } from 'uuid'
import type { Item, ItemType } from '~/types/item'
import { getAllItems, addItem, updateItem, deleteItem } from '~/utils/db'
import { getStartOfMonth, getEndOfMonth, getStartOfEffectiveDay, getEndOfEffectiveDay, addMonths, addYears } from '~/utils/dateHelpers'
import { useSettingsStore } from '~/stores/settings'

interface ItemsFetchState {
  inFlight: Promise<void> | null
  inFlightToken: object | null
  generation: number
}

const itemsFetchStates = new WeakMap<object, ItemsFetchState>()

function getItemsFetchState(store: object): ItemsFetchState {
  let state = itemsFetchStates.get(store)
  if (!state) {
    state = { inFlight: null, inFlightToken: null, generation: 0 }
    itemsFetchStates.set(store, state)
  }
  return state
}

export const useItemsStore = defineStore('items', {
  /**
   * ストアの状態
   */
  state: () => ({
    items: [] as Item[], // すべてのアイテム
    isLoading: false, // 読み込み中フラグ
    error: null as string | null, // エラーメッセージ
  }),

  /**
   * ゲッター（算出プロパティ）
   */
  getters: {
    /**
     * 特定の日のアイテムを取得
     * 日付変更線の設定を考慮する
     * @param dateString - 日付文字列（YYYY-MM-DD）
     * @returns その日のアイテムリスト（時刻順）
     */
    getItemsByDate: (state) => {
      return (dateString: string) => {
        const settingsStore = useSettingsStore()
        const dateChangeLine = settingsStore.dateChangeLine

        // 日付変更線を考慮した開始・終了時刻を取得
        const startOfDay = getStartOfEffectiveDay(dateString, dateChangeLine)
        const endOfDay = getEndOfEffectiveDay(dateString, dateChangeLine)

        return state.items
          .filter((item) => {
            const scheduledAt = new Date(item.scheduled_at)
            return scheduledAt >= startOfDay && scheduledAt <= endOfDay
          })
          .sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime())
      }
    },

    /**
     * 特定の月のアイテムを取得
     * @param yearMonth - 年月文字列（YYYY-MM）
     * @returns その月のアイテムリスト（時刻順）
     */
    getItemsByMonth: (state) => {
      return (yearMonth: string) => {
        const date = yearMonth + '-01'
        const { dateChangeLine } = useSettingsStore()
        const startOfMonth = getStartOfEffectiveDay(date, dateChangeLine)
        const endOfMonth = getStartOfEffectiveDay(addMonths(date, 1), dateChangeLine)
        return state.items
          .filter((item) => {
            const scheduledAt = new Date(item.scheduled_at)
            return scheduledAt >= startOfMonth && scheduledAt < endOfMonth
          })
          .sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime())
      }
    },

    /**
     * 特定の年のアイテムを取得
     * @param year - 年文字列（YYYY）
     * @returns その年のアイテムリスト（時刻順）
     */
    getItemsByYear: (state) => {
      return (year: string) => {
        const date = year + '-01-01'
        const { dateChangeLine } = useSettingsStore()
        const startOfYear = getStartOfEffectiveDay(date, dateChangeLine)
        const endOfYear = getStartOfEffectiveDay(addYears(date, 1), dateChangeLine)
        return state.items
          .filter((item) => {
            const scheduledAt = new Date(item.scheduled_at)
            return scheduledAt >= startOfYear && scheduledAt < endOfYear
          })
          .sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime())
      }
    },

    /**
     * 特定の月の一意のアイテム名を取得（オートコンプリート用）
     * 月内で入力された回数が多い順、回数が同じ場合は直近の入力日時順に並べる
     * @param yearMonth - 年月文字列（YYYY-MM）
     * @returns その月の一意のアイテム名リスト（入力回数の多い順）
     */
    getUniqueItemTitlesByMonth: (state) => {
      return (yearMonth: string) => {
        const startOfMonth = getStartOfMonth(yearMonth + '-01')
        const endOfMonth = getEndOfMonth(yearMonth + '-01')

        // 月内のアイテムをフィルタリング
        const monthItems = state.items
          .filter((item) => {
            const scheduledAt = new Date(item.scheduled_at)
            return scheduledAt >= startOfMonth && scheduledAt <= endOfMonth
          })
          .filter(item => item.title.trim().length > 0)

        // タイトルごとに出現回数と最新の入力日時を集計
        const titleStats = new Map<string, { count: number, latestDate: Date }>()

        monthItems.forEach((item) => {
          const title = item.title.trim()
          const existing = titleStats.get(title)
          const scheduledAt = new Date(item.scheduled_at)

          if (existing) {
            existing.count++
            // より新しい日時で更新
            if (scheduledAt > existing.latestDate) {
              existing.latestDate = scheduledAt
            }
          }
          else {
            titleStats.set(title, { count: 1, latestDate: scheduledAt })
          }
        })

        // タイトルを配列に変換し、回数の多い順、同じ回数の場合は日時の新しい順でソート
        return Array.from(titleStats.entries())
          .sort((a, b) => {
            // まず出現回数で比較（降順）
            if (b[1].count !== a[1].count) {
              return b[1].count - a[1].count
            }
            // 回数が同じ場合は日時で比較（新しい順）
            return b[1].latestDate.getTime() - a[1].latestDate.getTime()
          })
          .map(entry => entry[0])
      }
    },

    /**
     * キーワードでアイテムを検索
     * @param keyword - 検索キーワード
     * @param type - アイテムタイプでフィルタ（省略可）
     * @returns 検索結果のアイテムリスト（日時順）
     */
    searchItems: (state) => {
      return (keyword: string, type?: ItemType) => {
        const lowerKeyword = keyword.toLowerCase().trim()

        // フィルタリング処理
        let filteredItems = state.items

        // タイプフィルタ
        if (type) {
          filteredItems = filteredItems.filter(item => item.type === type)
        }

        // キーワード検索
        if (lowerKeyword) {
          filteredItems = filteredItems.filter((item) => {
            const titleMatch = item.title.toLowerCase().includes(lowerKeyword)
            const notesMatch = item.notes.toLowerCase().includes(lowerKeyword)
            const amountMatch = item.amount.toString().includes(lowerKeyword)
            return titleMatch || notesMatch || amountMatch
          })
        }

        // 日時の降順でソート（新しいものが先）
        return filteredItems.slice().sort((a, b) => {
          return new Date(b.scheduled_at).getTime() - new Date(a.scheduled_at).getTime()
        })
      }
    },

    /**
     * 特定の日の摂取カロリー合計を取得
     * @param dateString - 日付文字列（YYYY-MM-DD）
     * @returns 摂取カロリー合計
     */
    getTotalCaloriesByDate: (state) => {
      return (dateString: string) => {
        const settingsStore = useSettingsStore()
        const dateChangeLine = settingsStore.dateChangeLine

        const startOfDay = getStartOfEffectiveDay(dateString, dateChangeLine)
        const endOfDay = getEndOfEffectiveDay(dateString, dateChangeLine)

        return state.items
          .filter((item) => {
            const scheduledAt = new Date(item.scheduled_at)
            return scheduledAt >= startOfDay && scheduledAt <= endOfDay && item.mealLog?.calories
          })
          .reduce((sum, item) => sum + (item.mealLog?.calories || 0), 0)
      }
    },

    /**
     * 特定の月の摂取カロリー合計を取得
     * @param yearMonth - 年月文字列（YYYY-MM）
     * @returns 摂取カロリー合計
     */
    getTotalCaloriesByMonth: (state) => {
      return (yearMonth: string) => {
        const startOfMonth = getStartOfMonth(yearMonth + '-01')
        const endOfMonth = getEndOfMonth(yearMonth + '-01')

        return state.items
          .filter((item) => {
            const scheduledAt = new Date(item.scheduled_at)
            return scheduledAt >= startOfMonth && scheduledAt <= endOfMonth && item.mealLog?.calories
          })
          .reduce((sum, item) => sum + (item.mealLog?.calories || 0), 0)
      }
    },

    /**
     * 特定の日の食事ログ付きアイテムを取得
     * @param dateString - 日付文字列（YYYY-MM-DD）
     * @returns 食事ログ付きアイテムリスト（時刻順）
     */
    getMealItemsByDate: (state) => {
      return (dateString: string) => {
        const settingsStore = useSettingsStore()
        const dateChangeLine = settingsStore.dateChangeLine

        const startOfDay = getStartOfEffectiveDay(dateString, dateChangeLine)
        const endOfDay = getEndOfEffectiveDay(dateString, dateChangeLine)

        return state.items
          .filter((item) => {
            const scheduledAt = new Date(item.scheduled_at)
            return scheduledAt >= startOfDay && scheduledAt <= endOfDay && item.mealLog
          })
          .sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime())
      }
    },
  },

  /**
   * アクション（操作メソッド）
   */
  actions: {
    /**
     * データベースからすべてのアイテムを取得
     * 進行中の取得がある場合は重複呼び出しを集約し、force指定時は最新データで上書きする
     */
    async fetchItems(options?: { force?: boolean }) {
      const fetchState = getItemsFetchState(this)
      if (!options?.force && fetchState.inFlight) {
        return fetchState.inFlight
      }

      const generation = ++fetchState.generation
      const fetchToken = {}
      fetchState.inFlightToken = fetchToken
      this.isLoading = true
      this.error = null

      const promise = (async () => {
        try {
          const items = await getAllItems()
          if (fetchState.generation === generation) {
            this.items = items
          }
        }
        catch (e) {
          if (fetchState.generation === generation) {
            this.error = e instanceof Error ? e.message : 'アイテムの取得に失敗しました'
          }
        }
        finally {
          if (fetchState.inFlightToken === fetchToken) {
            fetchState.inFlight = null
            fetchState.inFlightToken = null
          }
          if (!fetchState.inFlight) {
            this.isLoading = false
          }
        }
      })()

      if (fetchState.inFlightToken === fetchToken) {
        fetchState.inFlight = promise
      }
      return promise
    },

    /**
     * 新しいアイテムを作成
     * @param data - アイテムデータ（ID、作成日時は自動生成）
     * @returns 作成されたアイテム
     */
    async createItem(data: {
      title: string
      amount: number
      type: ItemType
      scheduled_at: Date
      notes?: string
      categoryId?: string
      mealLog?: import('~/types/item').MealLog
      photos?: string[]
      is_important?: boolean
    }) {
      const newItem: Item = {
        id: uuidv4(),
        title: data.title,
        amount: data.amount,
        type: data.type,
        ...(data.type === 'expense' && data.categoryId ? { categoryId: data.categoryId } : {}),
        is_completed: false,
        is_important: data.is_important ?? false,
        scheduled_at: data.scheduled_at,
        executed_at: null,
        created_at: new Date(),
        notes: data.notes || '',
        mealLog: data.mealLog,
        // Proxyオブジェクトを避けるため、photosもtoRawで変換
        photos: data.photos ? toRaw(data.photos) : undefined,
      }
      await addItem(newItem)
      const fetchState = getItemsFetchState(this)
      fetchState.generation += 1
      fetchState.inFlight = null
      fetchState.inFlightToken = null
      this.items.push(newItem)
      return newItem
    },

    /**
     * アイテムを更新
     * @param id - アイテムID
     * @param data - 更新するデータ
     * @returns 更新されたアイテム、または見つからない場合はnull
     */
    async updateItemById(id: string, data: Partial<Omit<Item, 'id' | 'created_at'>>) {
      if (!this.items.some(item => item.id === id)) return null
      const changes = { ...data }
      if (changes.photos) changes.photos = toRaw(changes.photos)
      const updatedItem = await updateItem(id, changes)
      if (!updatedItem) return null
      const fetchState = getItemsFetchState(this)
      fetchState.generation += 1
      fetchState.inFlight = null
      fetchState.inFlightToken = null
      const index = this.items.findIndex(item => item.id === id)
      if (index !== -1) this.items[index] = updatedItem
      return updatedItem
    },

    /**
     * アイテムの完了状態を切り替え
     * 注：完了状態の切り替えでは実行日時を更新しない（手動で設定する）
     * @param id - アイテムID
     */
    async toggleComplete(id: string) {
      const item = this.items.find(item => item.id === id)
      if (item) {
        const isCompleted = !item.is_completed
        await this.updateItemById(id, {
          is_completed: isCompleted,
        })
      }
    },

    /**
     * アイテムの重要フラグを切り替え
     * @param id - アイテムID
     */
    async toggleImportant(id: string) {
      const item = this.items.find(item => item.id === id)
      if (item) {
        const isImportant = !item.is_important
        await this.updateItemById(id, {
          is_important: isImportant,
        })
      }
    },

    /**
     * アイテムを削除
     * @param id - 削除するアイテムのID
     */
    async deleteItemById(id: string) {
      await deleteItem(id)
      const fetchState = getItemsFetchState(this)
      fetchState.generation += 1
      fetchState.inFlight = null
      fetchState.inFlightToken = null
      const index = this.items.findIndex(item => item.id === id)
      if (index !== -1) {
        this.items.splice(index, 1)
      }
    },
  },
})
