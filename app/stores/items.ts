/**
 * Piniaストア: アイテム管理
 * TODO、収入、支出のCRUD操作とフィルタリングを提供します。
 * 日付変更線を考慮した集計日判定は itemSchedule.ts の getItemAggregationDate に集約し、
 * 状態依存操作は IndexedDB 単一トランザクション内で最新レコードを読み取って実行します。
 */
import { defineStore } from 'pinia'
import { toRaw } from 'vue'
import { v4 as uuidv4 } from 'uuid'
import type {
  Item,
  ItemCreateInput,
  ItemEditPayload,
  ItemType,
  ItemUpdateChanges,
  TodoScheduleIntent,
} from '~/types/item'
import {
  addItem,
  bulkRenameItemTitlesInDB,
  deleteItem,
  getAllItems,
  toggleItemCompleteInDB,
  toggleItemImportantInDB,
  transitionTodoScheduleInDB,
  updateItem,
  updateItemWithEditInDB,
} from '~/utils/db'
import {
  getUniqueItemTitles,
  type BulkRenameItemTitlesOptions,
  type TitleRenameScope,
} from '~/utils/titleNormalization'
import {
  compareCompletedUnscheduledTodos,
  compareDailyTimelineItems,
  compareDateOnlyTodos,
  compareItemsForDailyList,
  compareItemsForSearch,
  getItemAggregationDate,
  getItemSortTimestamp,
  ItemScheduleTransitionError,
  validateItemSchedule,
} from '~/utils/itemSchedule'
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

function bumpFetchGeneration(store: object) {
  const fetchState = getItemsFetchState(store)
  fetchState.generation += 1
  fetchState.inFlight = null
  fetchState.inFlightToken = null
}

export interface DailyItemSections {
  dateOnlyTodos: Item[]
  timelineItems: Item[]
  completedUnscheduledTodos: Item[]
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
     * 実効日付（YYYY-MM-DD）ごとのアイテム配列マップ（O(1) 日次参照用キャッシュ）
     * 各アイテムは getItemAggregationDate により最大 1 つの日付バケットのみに格納される（二重計上防止）
     */
    itemsByEffectiveDateMap: (state): Map<string, Item[]> => {
      const { dateChangeLine } = useSettingsStore()
      const map = new Map<string, Item[]>()
      for (const item of state.items) {
        const aggDate = getItemAggregationDate(item, dateChangeLine)
        if (!aggDate) continue
        const bucket = map.get(aggDate)
        if (bucket) {
          bucket.push(item)
        }
        else {
          map.set(aggDate, [item])
        }
      }
      return map
    },

    /**
     * 日時なしの未完了 TODO 件数（日次画面・メニュー導線のバッジ表示用）
     */
    unscheduledPendingTodoCount: (state): number => {
      let count = 0
      for (const item of state.items) {
        if (item.type === 'todo' && item.schedule_mode === 'none' && !item.is_completed) {
          count += 1
        }
      }
      return count
    },

    /**
     * すべての TODO アイテム（日時なし・日付のみ・日時指定）
     */
    allTodos: (state): Item[] => {
      return state.items.filter(item => item.type === 'todo')
    },

    /**
     * 特定の日のアイテムを取得（日付変更線を考慮）
     * 日付のみ → タイムライン（日時指定）→ 予定なしで完了したTODO の順で安定整列
     * @param dateString - 日付文字列（YYYY-MM-DD）
     */
    getItemsByDate(): (dateString: string) => Item[] {
      return (dateString: string) => {
        const bucket = this.itemsByEffectiveDateMap.get(dateString)
        if (!bucket || bucket.length === 0) return []
        return bucket.slice().sort(compareItemsForDailyList)
      }
    },

    /**
     * 日次画面用の 3 セクションに重複なく分割して取得
     */
    getDailyItemSections(): (dateString: string) => DailyItemSections {
      return (dateString: string) => {
        const bucket = this.itemsByEffectiveDateMap.get(dateString)
        if (!bucket || bucket.length === 0) {
          return {
            dateOnlyTodos: [],
            timelineItems: [],
            completedUnscheduledTodos: [],
          }
        }

        const dateOnlyTodos: Item[] = []
        const timelineItems: Item[] = []
        const completedUnscheduledTodos: Item[] = []

        for (const item of bucket) {
          if (item.schedule_mode === 'date') {
            dateOnlyTodos.push(item)
          }
          else if (item.schedule_mode === 'datetime') {
            timelineItems.push(item)
          }
          else if (item.is_completed) {
            completedUnscheduledTodos.push(item)
          }
        }

        dateOnlyTodos.sort(compareDateOnlyTodos)
        timelineItems.sort(compareDailyTimelineItems)
        completedUnscheduledTodos.sort(compareCompletedUnscheduledTodos)

        return {
          dateOnlyTodos,
          timelineItems,
          completedUnscheduledTodos,
        }
      }
    },

    /**
     * 特定の月のアイテムを取得（集計日ベース、日付変更線考慮）
     * @param yearMonth - 年月文字列（YYYY-MM）
     */
    getItemsByMonth: (state) => {
      return (yearMonth: string) => {
        const { dateChangeLine } = useSettingsStore()
        const prefix = `${yearMonth}-`
        return state.items
          .filter((item) => {
            const aggDate = getItemAggregationDate(item, dateChangeLine)
            return aggDate !== null && aggDate.startsWith(prefix)
          })
          .sort((a, b) => {
            const aDate = getItemAggregationDate(a, dateChangeLine) ?? ''
            const bDate = getItemAggregationDate(b, dateChangeLine) ?? ''
            if (aDate !== bDate) return aDate.localeCompare(bDate)
            return compareItemsForDailyList(a, b)
          })
      }
    },

    /**
     * 特定の年のアイテムを取得（集計日ベース、日付変更線考慮）
     * @param year - 年文字列（YYYY）
     */
    getItemsByYear: (state) => {
      return (year: string) => {
        const { dateChangeLine } = useSettingsStore()
        const prefix = `${year}-`
        return state.items
          .filter((item) => {
            const aggDate = getItemAggregationDate(item, dateChangeLine)
            return aggDate !== null && aggDate.startsWith(prefix)
          })
          .sort((a, b) => {
            const aDate = getItemAggregationDate(a, dateChangeLine) ?? ''
            const bDate = getItemAggregationDate(b, dateChangeLine) ?? ''
            if (aDate !== bDate) return aDate.localeCompare(bDate)
            return compareItemsForDailyList(a, b)
          })
      }
    },

    /**
     * 特定の月の一意のアイテム名を取得（オートコンプリート用）
     * 月内で入力された回数が多い順、回数が同じ場合は直近の入力日時順に並べる
     * @param yearMonth - 年月文字列（YYYY-MM）
     */
    getUniqueItemTitlesByMonth: (state) => {
      return (yearMonth: string) => {
        const { dateChangeLine } = useSettingsStore()
        const prefix = `${yearMonth}-`

        const monthItems = state.items
          .filter((item) => {
            const aggDate = getItemAggregationDate(item, dateChangeLine)
            return aggDate !== null && aggDate.startsWith(prefix)
          })
          .filter(item => item.title.trim().length > 0)

        const titleStats = new Map<string, { count: number, latestTimestamp: number }>()

        for (const item of monthItems) {
          const title = item.title.trim()
          const existing = titleStats.get(title)
          const timestamp = getItemSortTimestamp(item)

          if (existing) {
            existing.count += 1
            if (timestamp > existing.latestTimestamp) {
              existing.latestTimestamp = timestamp
            }
          }
          else {
            titleStats.set(title, { count: 1, latestTimestamp: timestamp })
          }
        }

        return Array.from(titleStats.entries())
          .sort((a, b) => {
            if (b[1].count !== a[1].count) {
              return b[1].count - a[1].count
            }
            return b[1].latestTimestamp - a[1].latestTimestamp
          })
          .map(entry => entry[0])
      }
    },

    /**
     * TODO 専用画面のオートコンプリート用の一意 TODO タイトル一覧
     */
    getUniqueTodoTitles: (state): string[] => {
      const titleStats = new Map<string, { count: number, latestTimestamp: number }>()
      for (const item of state.items) {
        if (item.type !== 'todo') continue
        const title = item.title.trim()
        if (!title) continue
        const timestamp = getItemSortTimestamp(item)
        const existing = titleStats.get(title)
        if (existing) {
          existing.count += 1
          if (timestamp > existing.latestTimestamp) {
            existing.latestTimestamp = timestamp
          }
        }
        else {
          titleStats.set(title, { count: 1, latestTimestamp: timestamp })
        }
      }
      return Array.from(titleStats.entries())
        .sort((a, b) => {
          if (b[1].count !== a[1].count) return b[1].count - a[1].count
          return b[1].latestTimestamp - a[1].latestTimestamp
        })
        .map(entry => entry[0])
    },

    /**
     * 表記揺れ修正ツール用の種別スコープ別一意タイトル一覧（出現回数降順・最新日時降順）
     */
    getUniqueItemTitlesByScope: (state) => {
      return (scope: TitleRenameScope = 'all'): string[] => {
        return getUniqueItemTitles(state.items, scope)
      }
    },

    /**
     * キーワードでアイテムを検索
     * @param keyword - 検索キーワード
     * @param type - アイテムタイプでフィルタ（省略可）
     */
    searchItems: (state) => {
      return (keyword: string, type?: ItemType) => {
        const { dateChangeLine } = useSettingsStore()
        const lowerKeyword = keyword.toLowerCase().trim()

        let filteredItems = state.items

        if (type) {
          filteredItems = filteredItems.filter(item => item.type === type)
        }

        if (lowerKeyword) {
          filteredItems = filteredItems.filter((item) => {
            const titleMatch = item.title.toLowerCase().includes(lowerKeyword)
            const notesMatch = item.notes.toLowerCase().includes(lowerKeyword)
            const amountMatch = item.amount.toString().includes(lowerKeyword)
            return titleMatch || notesMatch || amountMatch
          })
        }

        return filteredItems.slice().sort((a, b) => compareItemsForSearch(a, b, dateChangeLine))
      }
    },

    /**
     * 特定の日の摂取カロリー合計を取得（日付のみ食事ログ付き TODO も含む）
     * @param dateString - 日付文字列（YYYY-MM-DD）
     */
    getTotalCaloriesByDate(): (dateString: string) => number {
      return (dateString: string) => {
        const bucket = this.itemsByEffectiveDateMap.get(dateString)
        if (!bucket) return 0
        return bucket.reduce((sum, item) => sum + (item.mealLog?.calories || 0), 0)
      }
    },

    /**
     * 特定の月の摂取カロリー合計を取得（集計日ベース、日付変更線・日付のみ食事ログ対応）
     * @param yearMonth - 年月文字列（YYYY-MM）
     */
    getTotalCaloriesByMonth: (state) => {
      return (yearMonth: string) => {
        const { dateChangeLine } = useSettingsStore()
        const prefix = `${yearMonth}-`
        return state.items
          .filter((item) => {
            const aggDate = getItemAggregationDate(item, dateChangeLine)
            return aggDate !== null && aggDate.startsWith(prefix) && Boolean(item.mealLog?.calories)
          })
          .reduce((sum, item) => sum + (item.mealLog?.calories || 0), 0)
      }
    },

    /**
     * 特定の日の食事ログ付きアイテムを取得
     * @param dateString - 日付文字列（YYYY-MM-DD）
     */
    getMealItemsByDate(): (dateString: string) => Item[] {
      return (dateString: string) => {
        const bucket = this.itemsByEffectiveDateMap.get(dateString)
        if (!bucket) return []
        return bucket
          .filter(item => Boolean(item.mealLog))
          .slice()
          .sort(compareItemsForDailyList)
      }
    },
  },

  /**
   * アクション（操作メソッド）
   */
  actions: {
    /** ストア内の単一アイテムを最新 DB レコードで同期する */
    syncLocalItem(updatedItem: Item) {
      const index = this.items.findIndex(item => item.id === updatedItem.id)
      if (index !== -1) {
        this.items[index] = updatedItem
      }
      else {
        this.items.push(updatedItem)
      }
    },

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
    async createItem(data: ItemCreateInput) {
      const mode = data.schedule_mode ?? 'datetime'
      const candidate: Record<string, unknown> = {
        id: uuidv4(),
        title: data.title,
        amount: data.type === 'todo' ? 0 : data.amount,
        type: data.type,
        ...(data.type === 'expense' && data.categoryId ? { categoryId: data.categoryId } : {}),
        is_completed: data.is_completed ?? false,
        is_important: data.type === 'todo' ? (data.is_important ?? false) : false,
        schedule_mode: mode,
        scheduled_at: mode === 'datetime' ? data.scheduled_at : null,
        scheduled_date: mode === 'date' ? data.scheduled_date : null,
        executed_at: data.executed_at ?? null,
        created_at: new Date(),
        notes: data.notes || '',
        mealLog: data.mealLog,
        // Proxyオブジェクトを避けるため、photosもtoRawで変換
        photos: data.photos ? toRaw(data.photos) : undefined,
      }

      const newItem = validateItemSchedule(candidate)
      await addItem(newItem)
      bumpFetchGeneration(this)
      this.items.push(newItem)
      return newItem
    },

    /**
     * アイテムを更新
     * @param id - アイテムID
     * @param data - 更新するデータ
     */
    async updateItemById(id: string, data: ItemUpdateChanges) {
      if (!this.items.some(item => item.id === id)) return null
      const changes = { ...data }
      if (changes.photos) changes.photos = toRaw(changes.photos)
      const updatedItem = await updateItem(id, changes)
      if (!updatedItem) return null
      bumpFetchGeneration(this)
      this.syncLocalItem(updatedItem)
      return updatedItem
    },

    /**
     * 編集モーダルからの保存（単一 TX 内で最新レコードを読み取り共通遷移ルールで検証・更新）
     */
    async updateItemWithEdit(id: string, payload: ItemEditPayload) {
      const normalizedPayload: ItemEditPayload = {
        ...payload,
        ...(payload.hasPhotosChange
          ? { photos: payload.photos ? toRaw(payload.photos) : undefined }
          : {}),
      }
      try {
        const updatedItem = await updateItemWithEditInDB(id, normalizedPayload)
        bumpFetchGeneration(this)
        this.syncLocalItem(updatedItem)
        return updatedItem
      }
      catch (error) {
        if (error instanceof ItemScheduleTransitionError && error.latestItem) {
          this.syncLocalItem(error.latestItem)
        }
        throw error
      }
    },

    /**
     * TODO カード簡易メニューからの予定状態変更（単一 TX 内で最新レコードに対して共通ルールを適用）
     */
    async updateTodoSchedule(id: string, intent: TodoScheduleIntent) {
      try {
        const updatedItem = await transitionTodoScheduleInDB(id, intent)
        bumpFetchGeneration(this)
        this.syncLocalItem(updatedItem)
        return updatedItem
      }
      catch (error) {
        if (error instanceof ItemScheduleTransitionError && error.latestItem) {
          this.syncLocalItem(error.latestItem)
        }
        throw error
      }
    },

    /**
     * アイテムの完了状態を切り替え（単一 TX 内で最新レコードから遷移）
     * - none: 完了時は現在日時を executed_at に記録、取り消し時は executed_at を null へ戻す
     * - date / datetime: 実行日時を変更せず is_completed のみ切り替える
     */
    async toggleComplete(id: string) {
      const updatedItem = await toggleItemCompleteInDB(id)
      if (!updatedItem) return null
      bumpFetchGeneration(this)
      this.syncLocalItem(updatedItem)
      return updatedItem
    },

    /**
     * アイテムの重要フラグを切り替え（単一 TX 内で最新レコードから遷移）
     */
    async toggleImportant(id: string) {
      const updatedItem = await toggleItemImportantInDB(id)
      if (!updatedItem) return null
      bumpFetchGeneration(this)
      this.syncLocalItem(updatedItem)
      return updatedItem
    },

    /**
     * アイテムを削除
     * @param id - 削除するアイテムのID
     */
    async deleteItemById(id: string) {
      await deleteItem(id)
      bumpFetchGeneration(this)
      const index = this.items.findIndex(item => item.id === id)
      if (index !== -1) {
        this.items.splice(index, 1)
      }
    },

    /**
     * 指定タイトル・種別スコープに一致するアイテムのタイトルを一括変更する
     * IndexedDB の単一書き込みトランザクションで原子的に更新し、成功した最新レコードを単一パス O(N+M) でストアへ同期する
     */
    async bulkRenameTitles(options: BulkRenameItemTitlesOptions) {
      const result = await bulkRenameItemTitlesInDB(options)
      bumpFetchGeneration(this)
      if (result.updatedItems.length > 0) {
        const updatedById = new Map(result.updatedItems.map(item => [item.id, item]))
        const nextItems = this.items.map((item) => {
          const updated = updatedById.get(item.id)
          if (updated) {
            updatedById.delete(item.id)
            return updated
          }
          return item
        })
        if (updatedById.size > 0) {
          nextItems.push(...updatedById.values())
        }
        this.items = nextItems
      }
      return result
    },
  },
})
