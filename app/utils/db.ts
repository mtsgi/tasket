/**
 * IndexedDB データベース操作ユーティリティ
 * アプリケーションのデータ永続化を担当します。
 * idb ライブラリを使用してIndexedDBを操作します。
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { Item, DayTitle, Routine, RoutineLog, Preset, AppSettings, HealthData, DailyActivity, ExpenseCategory } from '~/types/item'
import type { CloudBackupConfig, BackupHistory } from '~/types/cloudBackup'
import { defaultExpenseCategories, ExpenseCategoryError, sortCategories } from '~/utils/expenseCategories'

/**
 * データベーススキーマの型定義
 * itemsストア、dayTitlesストア、routinesストア、routineLogsストア、presetsストア、appSettingsストア、healthDataストアを定義
 */
interface TasketDB extends DBSchema {
  expenseCategories: {
    key: string
    value: ExpenseCategory
  }
  dailyActivities: {
    key: string
    value: DailyActivity
  }
  // @ts-expect-error idbライブラリの型定義との互換性の問題
  items: {
    key: string
    value: Item
    indexes: {
      'by-scheduled-at': Date // 予定日時でのインデックス
      'by-type': string // 種別でのインデックス
      'by-is-completed': boolean // 完了状態でのインデックス
      'by-is-important': boolean // 重要フラグでのインデックス
    }
  }
  dayTitles: {
    key: string
    value: DayTitle
    indexes: {
      'by-date': string // 日付でのインデックス
    }
  }
  routines: {
    key: string
    value: Routine
    indexes: {
      'by-yearMonth': string // 年月でのインデックス
    }
  }
  routineLogs: {
    key: string
    value: RoutineLog
    indexes: {
      'by-routineId': string // 日課IDでのインデックス
      'by-date': string // 日付でのインデックス
    }
  }
  presets: {
    key: string
    value: Preset
    indexes: {
      'by-type': string // 種別でのインデックス
    }
  }
  appSettings: {
    key: string
    value: AppSettings
  }
  healthData: {
    key: string
    value: HealthData
    indexes: {
      'by-date': string // 日付でのインデックス
    }
  }
  cloudBackupConfigs: {
    key: string
    value: CloudBackupConfig
    indexes: {
      'by-provider': string // プロバイダーでのインデックス
    }
  }
  backupHistory: {
    key: string
    value: BackupHistory
    indexes: {
      'by-configId': string // 設定IDでのインデックス
      'by-status': string // ステータスでのインデックス
    }
  }
}

// データベース名とバージョン
export const DB_NAME = 'tasket-db'
export const DB_VERSION = 10

// データベース接続のシングルトンインスタンス
let dbPromise: Promise<IDBPDatabase<TasketDB>> | null = null
let activeDB: IDBPDatabase<TasketDB> | null = null
const closedPromises = new WeakSet<Promise<IDBPDatabase<TasketDB>>>()
let dbUpgradeBlocked = false
const blockedListeners = new Set<(blocked: boolean) => void>()

function setDBUpgradeBlocked(blocked: boolean) {
  if (dbUpgradeBlocked === blocked) return
  dbUpgradeBlocked = blocked
  for (const listener of blockedListeners) {
    listener(blocked)
  }
}

function resetConnectionCache(targetPromise?: Promise<IDBPDatabase<TasketDB>>) {
  if (targetPromise && dbPromise !== targetPromise) return
  dbPromise = null
  activeDB = null
}

/**
 * DBアップグレードまたは削除が他タブによりブロックされているかどうかを返す
 */
export function isDBUpgradeBlocked(): boolean {
  return dbUpgradeBlocked
}

/**
 * DBブロック状態の変化を購読する
 */
export function subscribeDBBlocked(listener: (blocked: boolean) => void): () => void {
  blockedListeners.add(listener)
  return () => {
    blockedListeners.delete(listener)
  }
}

/**
 * 開いているIndexedDB接続を閉じてキャッシュをリセットする
 */
export function closeDB(): void {
  if (dbPromise) {
    closedPromises.add(dbPromise)
  }
  if (activeDB) {
    activeDB.close()
  }
  resetConnectionCache()
  setDBUpgradeBlocked(false)
}

/**
 * IndexedDBデータベースを削除し、実際の削除完了を待機する
 * 他タブによりブロックされた場合は成功扱いにせず、ブロック状態を通知して完了を待つ
 */
export function deleteDB(): Promise<void> {
  closeDB()
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME)
    request.onblocked = () => {
      console.warn('データベースの削除が他タブによりブロックされています')
      setDBUpgradeBlocked(true)
    }
    request.onsuccess = () => {
      setDBUpgradeBlocked(false)
      resolve()
    }
    request.onerror = () => {
      setDBUpgradeBlocked(false)
      reject(request.error ?? new Error('Failed to delete database'))
    }
  })
}

/**
 * データベース接続を取得
 * 初回呼び出し時にデータベースを初期化し、以降は同じ接続を再利用
 */
export function getDB(): Promise<IDBPDatabase<TasketDB>> {
  if (!dbPromise) {
    const promise: Promise<IDBPDatabase<TasketDB>> = openDB<TasketDB>(DB_NAME, DB_VERSION, {
      upgrade(db, oldVersion, newVersion, transaction) {
        // バージョン1からのアップグレード
        if (oldVersion < 1) {
          // itemsオブジェクトストアを作成
          const itemsStore = db.createObjectStore('items', { keyPath: 'id' })
          itemsStore.createIndex('by-scheduled-at', 'scheduled_at')
          itemsStore.createIndex('by-type', 'type')
          itemsStore.createIndex('by-is-completed', 'is_completed')
        }

        // バージョン2の新機能: 日タイトル、日課、日課ログ
        if (oldVersion < 2) {
          // dayTitlesオブジェクトストアを作成
          const dayTitlesStore = db.createObjectStore('dayTitles', { keyPath: 'id' })
          dayTitlesStore.createIndex('by-date', 'date')

          // routinesオブジェクトストアを作成
          const routinesStore = db.createObjectStore('routines', { keyPath: 'id' })
          routinesStore.createIndex('by-yearMonth', 'yearMonth')

          // routineLogsオブジェクトストアを作成
          const routineLogsStore = db.createObjectStore('routineLogs', { keyPath: 'id' })
          routineLogsStore.createIndex('by-routineId', 'routineId')
          routineLogsStore.createIndex('by-date', 'date')
        }

        // バージョン3の新機能: プリセット
        if (oldVersion < 3) {
          // presetsオブジェクトストアを作成
          const presetsStore = db.createObjectStore('presets', { keyPath: 'id' })
          presetsStore.createIndex('by-type', 'type')
        }

        // バージョン4の新機能: 日課ログのステータス三値化
        if (oldVersion < 4) {
          // 既存の日課ログを新しい形式に移行（バージョン2以降に日課ログが存在）
          if (oldVersion >= 2) {
            const routineLogsStore = transaction.objectStore('routineLogs')
            const request = routineLogsStore.getAll()

            // @ts-expect-error トランザクション内でのgetAll()はIDBRequestを返す
            request.onsuccess = () => {
              // @ts-expect-error トランザクション内でのgetAll()はIDBRequestを返す
              const logs = request.result as RoutineLog[]
              logs.forEach((log) => {
                // is_completedからstatusに変換
                if ('is_completed' in log && !('status' in log)) {
                  const migratedLog = {
                    // @ts-expect-error 旧データ形式との互換性のため無視
                    ...log,
                    // @ts-expect-error 旧データ形式との互換性のため無視
                    status: log.is_completed ? ('achieved' as const) : ('not_achieved' as const),
                  }
                  // 後方互換性のためis_completedは保持
                  routineLogsStore.put(migratedLog)
                }
              })
            }
          }
        }

        // バージョン5の新機能: アプリ設定（チュートリアル状態など）
        if (oldVersion < 5) {
          // appSettingsオブジェクトストアを作成
          db.createObjectStore('appSettings', { keyPath: 'id' })
        }

        // バージョン6の新機能: 健康データ
        if (oldVersion < 6) {
          // healthDataオブジェクトストアを作成
          const healthDataStore = db.createObjectStore('healthData', { keyPath: 'id' })
          healthDataStore.createIndex('by-date', 'date')
        }

        // バージョン7の新機能: クラウドバックアップ
        if (oldVersion < 7) {
          // cloudBackupConfigsオブジェクトストアを作成
          const cloudBackupConfigsStore = db.createObjectStore('cloudBackupConfigs', { keyPath: 'id' })
          cloudBackupConfigsStore.createIndex('by-provider', 'provider')

          // backupHistoryオブジェクトストアを作成
          const backupHistoryStore = db.createObjectStore('backupHistory', { keyPath: 'id' })
          backupHistoryStore.createIndex('by-configId', 'configId')
          backupHistoryStore.createIndex('by-status', 'status')
        }

        // バージョン8の新機能: 重要フラグ
        if (oldVersion < 8) {
          // itemsストアに重要フラグのインデックスを追加
          const itemsStore = transaction.objectStore('items')
          itemsStore.createIndex('by-is-important', 'is_important')
        }
        if (oldVersion < 9) {
          db.createObjectStore('dailyActivities', { keyPath: 'date' })
        }
        if (oldVersion < 10) {
          const categories = db.createObjectStore('expenseCategories', { keyPath: 'id' })
          for (const category of defaultExpenseCategories) {
            // 書き込みエラー時は IndexedDB がアップグレード全体を中止する。
            void categories.add(category).catch(() => {})
          }
        }
      },
      blocked() {
        console.warn('データベースのアップグレードが他タブによりブロックされています')
        setDBUpgradeBlocked(true)
      },
      blocking(_currentVersion, _blockedVersion, event) {
        const dbToClose = activeDB ?? (event.target as IDBDatabase | null)
        resetConnectionCache(promise)
        dbToClose?.close()
      },
      terminated() {
        resetConnectionCache(promise)
      },
    }).then((db) => {
      setDBUpgradeBlocked(false)
      if (closedPromises.has(promise)) {
        db.close()
        return db
      }
      if (dbPromise === promise) {
        activeDB = db
      }
      return db
    }).catch((error) => {
      setDBUpgradeBlocked(false)
      resetConnectionCache(promise)
      throw error
    })
    dbPromise = promise
  }
  return dbPromise
}

export async function getAllDailyActivities(): Promise<DailyActivity[]> {
  const db = await getDB()
  return (await db.getAll('dailyActivities')).map(activity => ({
    ...activity,
    firstOpenedAt: new Date(activity.firstOpenedAt),
  }))
}

/** 同一日を複数タブで開いても最初の1回だけ保存・通知する。 */
export async function recordDailyActivity(activity: DailyActivity): Promise<boolean> {
  const db = await getDB()
  const tx = db.transaction('dailyActivities', 'readwrite')
  const existing = await tx.store.get(activity.date)
  if (!existing) await tx.store.add(activity)
  await tx.done
  return !existing
}

/** ローカルインポートでは同日のより早い利用履歴を保持する。 */
export async function saveDailyActivity(activity: DailyActivity): Promise<void> {
  const db = await getDB()
  const tx = db.transaction('dailyActivities', 'readwrite')
  const existing = await tx.store.get(activity.date)
  if (!existing || activity.firstOpenedAt < new Date(existing.firstOpenedAt)) {
    await tx.store.put(activity)
  }
  await tx.done
}

// ============================================
// Items（アイテム）関連の操作
// ============================================

/**
 * すべてのアイテムを取得
 * 日付型を適切に復元して返す
 */
export async function getAllItems(): Promise<Item[]> {
  const db = await getDB()
  const items = await db.getAll('items')
  // IndexedDBから取得した日付文字列をDateオブジェクトに変換
  return items.map(normalizeItem)
}

/**
 * アイテム件数のみを軽量に取得（写真データ等をメモリに展開しない）
 */
export async function getItemsCount(): Promise<number> {
  const db = await getDB()
  return db.count('items')
}

export function normalizeItem(item: Item): Item {
  return {
    ...item,
    scheduled_at: new Date(item.scheduled_at),
    executed_at: item.executed_at ? new Date(item.executed_at) : null,
    created_at: new Date(item.created_at),
    notes: item.notes || '',
    is_important: item.is_important ?? false,
  }
}

/**
 * IDでアイテムを取得
 * @param id - アイテムのID
 * @returns アイテム、または見つからない場合はundefined
 */
export async function getItemById(id: string): Promise<Item | undefined> {
  const db = await getDB()
  const item = await db.get('items', id)
  return item ? normalizeItem(item) : undefined
}

/**
 * アイテムを追加
 * @param item - 追加するアイテム
 */
export async function addItem(item: Item): Promise<void> {
  const db = await getDB()
  const tx = db.transaction(['items', 'expenseCategories'], 'readwrite')
  await commitTransaction(tx, async () => {
    await tx.objectStore('items').add(await validateCategoryReference({ ...item }, id => tx.objectStore('expenseCategories').get(id)))
  })
}

/**
 * アイテムを更新
 * @param id - 更新するアイテムのID
 * @param changes - 更新するフィールド
 */
export async function updateItem(id: string, changes: Partial<Omit<Item, 'id' | 'created_at'>>): Promise<Item | undefined> {
  const db = await getDB()
  const tx = db.transaction(['items', 'expenseCategories'], 'readwrite')
  return commitTransaction(tx, async () => {
    const store = tx.objectStore('items')
    const current = await store.get(id)
    if (!current) return undefined
    const updated = await validateCategoryReference({ ...current, ...changes }, key => tx.objectStore('expenseCategories').get(key))
    await store.put(updated)
    return normalizeItem(updated)
  })
}

/**
 * アイテムを削除
 * @param id - 削除するアイテムのID
 */
export async function deleteItem(id: string): Promise<void> {
  const db = await getDB()
  await db.delete('items', id)
}

/**
 * 日付範囲でアイテムを取得
 * @param startDate - 開始日
 * @param endDate - 終了日
 * @returns 範囲内のアイテムリスト
 */
export async function getItemsByDateRange(startDate: Date, endDate: Date): Promise<Item[]> {
  const items = await getAllItems()
  return items.filter((item) => {
    const scheduledAt = new Date(item.scheduled_at)
    return scheduledAt >= startDate && scheduledAt < endDate
  })
}

// ============================================
// DayTitles（日タイトル）関連の操作
// ============================================

/**
 * 日付で日タイトルを取得
 * @param date - 日付文字列（YYYY-MM-DD形式）
 * @returns 日タイトル、または見つからない場合はundefined
 */
export async function getDayTitleByDate(date: string): Promise<DayTitle | undefined> {
  const db = await getDB()
  const titles = await db.getAllFromIndex('dayTitles', 'by-date', date)
  if (titles.length > 0 && titles[0]) {
    return {
      ...titles[0],
      created_at: new Date(titles[0].created_at),
    }
  }
  return undefined
}

/**
 * 日タイトルを追加または更新
 * @param dayTitle - 日タイトル
 */
export async function saveDayTitle(dayTitle: DayTitle): Promise<void> {
  const db = await getDB()
  await db.put('dayTitles', dayTitle)
}

/**
 * 日タイトルを削除
 * @param id - 日タイトルのID
 */
export async function deleteDayTitle(id: string): Promise<void> {
  const db = await getDB()
  await db.delete('dayTitles', id)
}

/**
 * すべての日タイトルを取得
 * @returns すべての日タイトルリスト
 */
export async function getAllDayTitles(): Promise<DayTitle[]> {
  const db = await getDB()
  const titles = await db.getAll('dayTitles')
  return titles.map(title => ({
    ...title,
    created_at: new Date(title.created_at),
  }))
}

// ============================================
// Routines（日課）関連の操作
// ============================================

/**
 * 年月で日課を取得
 * @param yearMonth - 年月文字列（YYYY-MM形式）
 * @returns その月の日課リスト（順序順）
 */
export async function getRoutinesByYearMonth(yearMonth: string): Promise<Routine[]> {
  const db = await getDB()
  const routines = await db.getAllFromIndex('routines', 'by-yearMonth', yearMonth)
  return routines
    .map(routine => ({
      ...routine,
      created_at: new Date(routine.created_at),
    }))
    .sort((a, b) => a.order - b.order)
}

/**
 * すべての日課を取得
 * @returns すべての日課リスト
 */
export async function getAllRoutines(): Promise<Routine[]> {
  const db = await getDB()
  const routines = await db.getAll('routines')
  return routines.map(routine => ({
    ...routine,
    created_at: new Date(routine.created_at),
  }))
}

/**
 * 日課を追加
 * @param routine - 追加する日課
 */
export async function addRoutine(routine: Routine): Promise<void> {
  const db = await getDB()
  await db.add('routines', routine)
}

/**
 * 日課を更新
 * @param routine - 更新する日課
 */
export async function updateRoutine(routine: Routine): Promise<void> {
  const db = await getDB()
  await db.put('routines', routine)
}

/**
 * 日課を削除
 * @param id - 削除する日課のID
 */
export async function deleteRoutine(id: string): Promise<void> {
  const db = await getDB()
  await db.delete('routines', id)
  // 関連する日課ログも削除
  const logs = await db.getAllFromIndex('routineLogs', 'by-routineId', id)
  for (const log of logs) {
    await db.delete('routineLogs', log.id)
  }
}

// ============================================
// RoutineLogs（日課ログ）関連の操作
// ============================================

/**
 * 日付で日課ログを取得
 * @param date - 日付文字列（YYYY-MM-DD形式）
 * @returns その日の日課ログリスト
 */
export async function getRoutineLogsByDate(date: string): Promise<RoutineLog[]> {
  const db = await getDB()
  const logs = await db.getAllFromIndex('routineLogs', 'by-date', date)
  return logs.map(log => ({
    ...log,
    completed_at: log.completed_at ? new Date(log.completed_at) : null,
  }))
}

/**
 * 日課IDと日付で日課ログを取得
 * @param routineId - 日課ID
 * @param date - 日付文字列（YYYY-MM-DD形式）
 * @returns 日課ログ、または見つからない場合はundefined
 */
export async function getRoutineLog(routineId: string, date: string): Promise<RoutineLog | undefined> {
  const db = await getDB()
  const logs = await db.getAllFromIndex('routineLogs', 'by-date', date)
  const log = logs.find(l => l.routineId === routineId)
  if (log) {
    return {
      ...log,
      completed_at: log.completed_at ? new Date(log.completed_at) : null,
    }
  }
  return undefined
}

/**
 * 日課ログを追加または更新
 * @param log - 日課ログ
 */
export async function saveRoutineLog(log: RoutineLog): Promise<void> {
  const db = await getDB()
  await db.put('routineLogs', log)
}

/**
 * すべての日課ログを取得
 * @returns すべての日課ログリスト
 */
export async function getAllRoutineLogs(): Promise<RoutineLog[]> {
  const db = await getDB()
  const logs = await db.getAll('routineLogs')
  return logs.map(log => ({
    ...log,
    completed_at: log.completed_at ? new Date(log.completed_at) : null,
  }))
}

/**
 * 日付範囲で日課ログを取得
 * @param startDate - 開始日（YYYY-MM-DD形式）
 * @param endDate - 終了日（YYYY-MM-DD形式）
 * @returns 指定期間の日課ログリスト
 */
export async function getRoutineLogsByDateRange(startDate: string, endDate: string): Promise<RoutineLog[]> {
  const db = await getDB()
  const range = IDBKeyRange.bound(startDate, endDate)
  const logs = await db.getAllFromIndex('routineLogs', 'by-date', range)
  return logs.map(log => ({
    ...log,
    completed_at: log.completed_at ? new Date(log.completed_at) : null,
  }))
}

// ============================================
// Presets（プリセット）関連の操作
// ============================================

/**
 * すべてのプリセットを取得
 * @returns すべてのプリセットリスト（作成日時の新しい順）
 */
export async function getAllPresets(): Promise<Preset[]> {
  const db = await getDB()
  const presets = await db.getAll('presets')
  return presets
    .map(preset => ({
      ...preset,
      created_at: new Date(preset.created_at),
    }))
    .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
}

/**
 * IDでプリセットを取得
 * @param id - プリセットのID
 * @returns プリセット、または見つからない場合はundefined
 */
export async function getPresetById(id: string): Promise<Preset | undefined> {
  const db = await getDB()
  const preset = await db.get('presets', id)
  if (preset) {
    return {
      ...preset,
      created_at: new Date(preset.created_at),
    }
  }
  return undefined
}

/**
 * プリセットを追加
 * @param preset - 追加するプリセット
 */
export async function addPreset(preset: Preset): Promise<void> {
  const db = await getDB()
  const tx = db.transaction(['presets', 'expenseCategories'], 'readwrite')
  await commitTransaction(tx, async () => {
    await tx.objectStore('presets').add(await validateCategoryReference({ ...preset }, id => tx.objectStore('expenseCategories').get(id)))
  })
}

/**
 * プリセットを更新
 * @param id - 更新するプリセットのID
 * @param changes - 更新するフィールド
 */
export async function updatePreset(id: string, changes: Partial<Omit<Preset, 'id' | 'created_at'>>): Promise<Preset | undefined> {
  const db = await getDB()
  const tx = db.transaction(['presets', 'expenseCategories'], 'readwrite')
  return commitTransaction(tx, async () => {
    const store = tx.objectStore('presets')
    const current = await store.get(id)
    if (!current) return undefined
    const updated = await validateCategoryReference({ ...current, ...changes }, key => tx.objectStore('expenseCategories').get(key))
    await store.put(updated)
    return { ...updated, created_at: new Date(updated.created_at) }
  })
}

/**
 * プリセットを削除
 * @param id - 削除するプリセットのID
 */
export async function deletePreset(id: string): Promise<void> {
  const db = await getDB()
  await db.delete('presets', id)
}

// ============================================
// AppSettings（アプリ設定）関連の操作
// ============================================

/**
 * アプリ設定を取得
 * @returns アプリ設定、または見つからない場合はundefined
 */
export async function getAppSettings(): Promise<AppSettings | undefined> {
  const db = await getDB()
  const settings = await db.get('appSettings', 'app-settings')
  if (settings) {
    return {
      ...settings,
      updated_at: new Date(settings.updated_at),
    }
  }
  return undefined
}

/**
 * アプリ設定を保存または更新
 * @param settings - アプリ設定
 */
export async function saveAppSettings(settings: AppSettings): Promise<void> {
  const db = await getDB()
  await db.put('appSettings', settings)
}

/**
 * すべてのアプリ設定を取得
 * @returns すべてのアプリ設定リスト
 */
export async function getAllAppSettings(): Promise<AppSettings[]> {
  const db = await getDB()
  const settings = await db.getAll('appSettings')
  return settings.map(s => ({
    ...s,
    updated_at: new Date(s.updated_at),
  }))
}

// ============================================
// HealthData（健康データ）関連の操作
// ============================================

/**
 * 日付で健康データを取得
 * @param date - 日付文字列（YYYY-MM-DD形式）
 * @returns 健康データ、または見つからない場合はundefined
 */
export async function getHealthDataByDate(date: string): Promise<HealthData | undefined> {
  const db = await getDB()
  const dataList = await db.getAllFromIndex('healthData', 'by-date', date)
  if (dataList.length > 0 && dataList[0]) {
    return {
      ...dataList[0],
      created_at: new Date(dataList[0].created_at),
      updated_at: new Date(dataList[0].updated_at),
    }
  }
  return undefined
}

/**
 * すべての健康データを取得
 * @returns すべての健康データリスト
 */
export async function getAllHealthData(): Promise<HealthData[]> {
  const db = await getDB()
  const dataList = await db.getAll('healthData')
  return dataList.map(data => ({
    ...data,
    created_at: new Date(data.created_at),
    updated_at: new Date(data.updated_at),
  }))
}

/**
 * 健康データを追加または更新
 * @param healthData - 健康データ
 */
export async function saveHealthData(healthData: HealthData): Promise<void> {
  const db = await getDB()
  await db.put('healthData', healthData)
}

/**
 * 健康データを削除
 * @param id - 健康データのID
 */
export async function deleteHealthData(id: string): Promise<void> {
  const db = await getDB()
  await db.delete('healthData', id)
}

/**
 * 日付範囲で健康データを取得
 * @param startDate - 開始日（YYYY-MM-DD形式）
 * @param endDate - 終了日（YYYY-MM-DD形式）
 * @returns 指定期間の健康データリスト
 */
export async function getHealthDataByDateRange(startDate: string, endDate: string): Promise<HealthData[]> {
  const db = await getDB()
  const range = IDBKeyRange.bound(startDate, endDate)
  const dataList = await db.getAllFromIndex('healthData', 'by-date', range)
  return dataList.map(data => ({
    ...data,
    created_at: new Date(data.created_at),
    updated_at: new Date(data.updated_at),
  }))
}

// ============================================
// CloudBackupConfigs（クラウドバックアップ設定）関連の操作
// ============================================

/**
 * すべてのクラウドバックアップ設定を取得
 * @returns すべてのクラウドバックアップ設定リスト
 */
export async function getAllCloudBackupConfigs(): Promise<CloudBackupConfig[]> {
  const db = await getDB()
  const configs = await db.getAll('cloudBackupConfigs')
  return configs.map(config => ({
    ...config,
    created_at: new Date(config.created_at),
    updated_at: new Date(config.updated_at),
    last_backup_at: config.last_backup_at ? new Date(config.last_backup_at) : undefined,
  }))
}

/**
 * IDでクラウドバックアップ設定を取得
 * @param id - 設定ID
 * @returns クラウドバックアップ設定、または見つからない場合はundefined
 */
export async function getCloudBackupConfigById(id: string): Promise<CloudBackupConfig | undefined> {
  const db = await getDB()
  const config = await db.get('cloudBackupConfigs', id)
  if (config) {
    return {
      ...config,
      created_at: new Date(config.created_at),
      updated_at: new Date(config.updated_at),
      last_backup_at: config.last_backup_at ? new Date(config.last_backup_at) : undefined,
    }
  }
  return undefined
}

/**
 * クラウドバックアップ設定を追加または更新
 * @param config - クラウドバックアップ設定
 */
export async function saveCloudBackupConfig(config: CloudBackupConfig): Promise<void> {
  const db = await getDB()
  await db.put('cloudBackupConfigs', config)
}

/**
 * クラウドバックアップ設定を削除
 * @param id - 設定ID
 */
export async function deleteCloudBackupConfig(id: string): Promise<void> {
  const db = await getDB()
  await db.delete('cloudBackupConfigs', id)
  // 関連するバックアップ履歴も削除
  const histories = await db.getAllFromIndex('backupHistory', 'by-configId', id)
  for (const history of histories) {
    await db.delete('backupHistory', history.id)
  }
}

// ============================================
// BackupHistory（バックアップ履歴）関連の操作
// ============================================

/**
 * すべてのバックアップ履歴を取得
 * @returns すべてのバックアップ履歴リスト（作成日時の新しい順）
 */
export async function getAllBackupHistory(): Promise<BackupHistory[]> {
  const db = await getDB()
  const histories = await db.getAll('backupHistory')
  return histories
    .map(history => ({
      ...history,
      created_at: new Date(history.created_at),
    }))
    .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
}

/**
 * 設定IDでバックアップ履歴を取得
 * @param configId - 設定ID
 * @returns 設定IDに紐づくバックアップ履歴リスト
 */
export async function getBackupHistoryByConfigId(configId: string): Promise<BackupHistory[]> {
  const db = await getDB()
  const histories = await db.getAllFromIndex('backupHistory', 'by-configId', configId)
  return histories
    .map(history => ({
      ...history,
      created_at: new Date(history.created_at),
    }))
    .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
}

/**
 * バックアップ履歴を追加
 * @param history - バックアップ履歴
 */
export async function addBackupHistory(history: BackupHistory): Promise<void> {
  const db = await getDB()
  await db.add('backupHistory', history)
}

/**
 * バックアップ履歴を更新
 * @param history - バックアップ履歴
 */
export async function updateBackupHistory(history: BackupHistory): Promise<void> {
  const db = await getDB()
  await db.put('backupHistory', history)
}

/**
 * バックアップ履歴を削除
 * @param id - バックアップ履歴ID
 */
export async function deleteBackupHistory(id: string): Promise<void> {
  const db = await getDB()
  await db.delete('backupHistory', id)
}

export async function getExpenseCategories(): Promise<ExpenseCategory[]> {
  const db = await getDB()
  return sortCategories(await db.getAll('expenseCategories'))
}

/** リクエスト失敗や書き込み前の検証エラーでトランザクション全体を中止する。 */
export async function commitTransaction<T>(
  transaction: { done: Promise<void>, abort: () => void },
  work: () => Promise<T>,
): Promise<T> {
  const settled = transaction.done.catch(() => {})
  try {
    const result = await work()
    await transaction.done
    return result
  }
  catch (error) {
    try {
      transaction.abort()
    }
    catch {
      // リクエストエラーですでに中止された場合がある。
    }
    await settled
    throw error
  }
}

async function validateCategoryReference<T extends Item | Preset>(
  record: T, getCategory: (id: string) => Promise<ExpenseCategory | undefined>,
): Promise<T> {
  if (record.type !== 'expense' || !record.categoryId) {
    delete record.categoryId
  }
  else if (!await getCategory(record.categoryId)) {
    throw new ExpenseCategoryError('選択した支出カテゴリが見つかりません')
  }
  return record
}
