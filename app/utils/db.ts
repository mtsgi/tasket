/**
 * IndexedDB データベース操作ユーティリティ
 * アプリケーションのデータ永続化を担当します。
 * idb ライブラリを使用してIndexedDBを操作します。
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type {
  Item,
  ItemEditPayload,
  ItemUpdateChanges,
  DayTitle,
  Routine,
  RoutineLog,
  Preset,
  PresetUpdateChanges,
  AppSettings,
  HealthData,
  DailyActivity,
  ExpenseCategory,
  TodoScheduleIntent,
} from '~/types/item'
import type { CloudBackupConfig, BackupHistory } from '~/types/cloudBackup'
import { defaultExpenseCategories, ExpenseCategoryError, sortCategories } from '~/utils/expenseCategories'
import { getEndOfEffectiveDay, getStartOfEffectiveDay } from '~/utils/dateHelpers'
import {
  applyItemEditTransition,
  assertTransitionReady,
  compareItemsForDailyList,
  ItemScheduleTransitionError,
  planScheduleTransition,
  validateItemSchedule,
  validatePresetSchedule,
} from '~/utils/itemSchedule'
import {
  TitleNormalizationError,
  validateTitleRenameInput,
  type BulkRenameItemTitlesOptions,
  type BulkRenameItemTitlesResult,
} from '~/utils/titleNormalization'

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
      'by-scheduled-at': Date // 予定日時でのインデックス（datetime のみ sparse）
      'by-type': string // 種別でのインデックス
      'by-is-completed': boolean // 完了状態でのインデックス（後方互換維持）
      'by-is-important': boolean // 重要フラグでのインデックス（後方互換維持）
      'by-schedule-mode': string // 予定状態でのインデックス（none / date / datetime）
      'by-scheduled-date': string // 予定日付でのインデックス（date のみ sparse）
      'by-executed-at': Date // 実行日時でのインデックス（非 null のみ sparse）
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
export const DB_VERSION = 11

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

function toDateIfPresent(value: unknown): unknown {
  if (value instanceof Date || typeof value === 'string' || typeof value === 'number') {
    return new Date(value)
  }
  return value
}

/** v1〜v10 の旧アイテムレコードを v11（datetime）へ非破壊変換する（移行パス専用） */
function migrateLegacyItemRecordToV11(raw: Record<string, unknown>): Item {
  const migrated: Record<string, unknown> = {
    ...raw,
    schedule_mode: 'datetime',
    scheduled_at: toDateIfPresent(raw.scheduled_at),
    scheduled_date: null,
    executed_at: raw.executed_at ? toDateIfPresent(raw.executed_at) : null,
    created_at: toDateIfPresent(raw.created_at),
    notes: typeof raw.notes === 'string' ? raw.notes : '',
    is_important: typeof raw.is_important === 'boolean' ? raw.is_important : false,
    is_completed: typeof raw.is_completed === 'boolean' ? raw.is_completed : false,
  }
  return validateItemSchedule(migrated)
}

/** v3〜v10 の旧プリセットレコードを v11（datetime）へ非破壊変換する（移行パス専用） */
function migrateLegacyPresetRecordToV11(raw: Record<string, unknown>): Preset {
  const migrated: Record<string, unknown> = {
    ...raw,
    schedule_mode: 'datetime',
    created_at: toDateIfPresent(raw.created_at),
    notes: typeof raw.notes === 'string' ? raw.notes : '',
  }
  return validatePresetSchedule(migrated)
}

/**
 * データベース接続を取得
 * 初回呼び出し時にデータベースを初期化し、以降は同じ接続を再利用
 */
export function getDB(): Promise<IDBPDatabase<TasketDB>> {
  if (!dbPromise) {
    let upgradeError: unknown = null
    const promise: Promise<IDBPDatabase<TasketDB>> = openDB<TasketDB>(DB_NAME, DB_VERSION, {
      async upgrade(db, oldVersion, _newVersion, transaction) {
        try {
          // ============================================
          // Phase 1: 全バージョンの DDL（ストア・インデックス作成）を await より前に同期実行
          // ============================================
          if (oldVersion < 1) {
            const itemsStore = db.createObjectStore('items', { keyPath: 'id' })
            itemsStore.createIndex('by-scheduled-at', 'scheduled_at')
            itemsStore.createIndex('by-type', 'type')
            itemsStore.createIndex('by-is-completed', 'is_completed')
          }

          if (oldVersion < 2) {
            const dayTitlesStore = db.createObjectStore('dayTitles', { keyPath: 'id' })
            dayTitlesStore.createIndex('by-date', 'date')

            const routinesStore = db.createObjectStore('routines', { keyPath: 'id' })
            routinesStore.createIndex('by-yearMonth', 'yearMonth')

            const routineLogsStore = db.createObjectStore('routineLogs', { keyPath: 'id' })
            routineLogsStore.createIndex('by-routineId', 'routineId')
            routineLogsStore.createIndex('by-date', 'date')
          }

          if (oldVersion < 3) {
            const presetsStore = db.createObjectStore('presets', { keyPath: 'id' })
            presetsStore.createIndex('by-type', 'type')
          }

          if (oldVersion < 5) {
            db.createObjectStore('appSettings', { keyPath: 'id' })
          }

          if (oldVersion < 6) {
            const healthDataStore = db.createObjectStore('healthData', { keyPath: 'id' })
            healthDataStore.createIndex('by-date', 'date')
          }

          if (oldVersion < 7) {
            const cloudBackupConfigsStore = db.createObjectStore('cloudBackupConfigs', { keyPath: 'id' })
            cloudBackupConfigsStore.createIndex('by-provider', 'provider')

            const backupHistoryStore = db.createObjectStore('backupHistory', { keyPath: 'id' })
            backupHistoryStore.createIndex('by-configId', 'configId')
            backupHistoryStore.createIndex('by-status', 'status')
          }

          if (oldVersion < 8) {
            const itemsStore = transaction.objectStore('items')
            if (!itemsStore.indexNames.contains('by-is-important')) {
              itemsStore.createIndex('by-is-important', 'is_important')
            }
          }

          if (oldVersion < 9) {
            db.createObjectStore('dailyActivities', { keyPath: 'date' })
          }

          if (oldVersion < 10) {
            db.createObjectStore('expenseCategories', { keyPath: 'id' })
          }

          if (oldVersion < 11) {
            const itemsStore = transaction.objectStore('items')
            if (!itemsStore.indexNames.contains('by-schedule-mode')) {
              itemsStore.createIndex('by-schedule-mode', 'schedule_mode')
            }
            if (!itemsStore.indexNames.contains('by-scheduled-date')) {
              itemsStore.createIndex('by-scheduled-date', 'scheduled_date')
            }
            if (!itemsStore.indexNames.contains('by-executed-at')) {
              itemsStore.createIndex('by-executed-at', 'executed_at')
            }
          }

          // ============================================
          // Phase 2: 全バージョンの DML（データ移行）を単一 versionchange TX 内で順次 await 実行
          // ============================================

          // バージョン4: 日課ログのステータス三値化（v2/v3 からの移行）
          if (oldVersion >= 2 && oldVersion < 4) {
            const routineLogsStore = transaction.objectStore('routineLogs')
            let logCursor = await routineLogsStore.openCursor()
            while (logCursor) {
              const log = logCursor.value as Partial<RoutineLog> & { is_completed?: boolean }
              if ('is_completed' in log && !('status' in log)) {
                await logCursor.update({
                  ...(log as RoutineLog),
                  status: log.is_completed ? ('achieved' as const) : ('not_achieved' as const),
                })
              }
              logCursor = await logCursor.continue()
            }
          }

          // バージョン10: デフォルト支出カテゴリの初期投入（同一ターンで一括投入し TX 失活を防ぐ）
          if (oldVersion < 10) {
            const categoriesStore = transaction.objectStore('expenseCategories')
            await Promise.all(defaultExpenseCategories.map(category => categoriesStore.add(category)))
          }

          // バージョン11: items の 3 状態非破壊移行（カーソル 1 件ずつ・シャローマージで省メモリ維持）
          if (oldVersion >= 1 && oldVersion < 11) {
            const itemsStore = transaction.objectStore('items')
            let itemCursor = await itemsStore.openCursor()
            while (itemCursor) {
              const raw = itemCursor.value as unknown as Record<string, unknown>
              if (raw.schedule_mode === undefined) {
                const migrated = migrateLegacyItemRecordToV11(raw)
                await itemCursor.update(migrated)
              }
              else {
                normalizeItem(itemCursor.value)
              }
              itemCursor = await itemCursor.continue()
            }
          }

          // バージョン11: presets の 3 状態非破壊移行
          if (oldVersion >= 3 && oldVersion < 11) {
            const presetsStore = transaction.objectStore('presets')
            let presetCursor = await presetsStore.openCursor()
            while (presetCursor) {
              const raw = presetCursor.value as unknown as Record<string, unknown>
              if (raw.schedule_mode === undefined) {
                const migrated = migrateLegacyPresetRecordToV11(raw)
                await presetCursor.update(migrated)
              }
              else {
                normalizePreset(presetCursor.value)
              }
              presetCursor = await presetCursor.continue()
            }
          }
        }
        catch (error) {
          // idb は upgrade コールバックの返却 Promise を捕捉しないため、
          // 元の例外を退避し明示的に versionchange トランザクションを abort して
          // openDB() 本体の拒否と完全ロールバックを保証する（未処理拒否を出さない）
          upgradeError = error
          transaction.done.catch(() => {})
          try {
            transaction.abort()
          }
          catch {
            // 既に abort 済みの場合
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
      throw upgradeError ?? error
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

/**
 * IndexedDB から取得した v11 アイテムの日付型を復元し、厳格に整合性を検証する。
 * 不正な schedule_mode や矛盾フィールドを黙って補完・修復しない。
 */
export function normalizeItem(item: Item): Item {
  const record = item as unknown as Record<string, unknown>
  const restored: Record<string, unknown> = {
    ...record,
    scheduled_at: record.scheduled_at === null ? null : toDateIfPresent(record.scheduled_at),
    scheduled_date: record.scheduled_date,
    executed_at: record.executed_at === null ? null : toDateIfPresent(record.executed_at),
    created_at: toDateIfPresent(record.created_at),
    notes: typeof record.notes === 'string' ? record.notes : '',
    is_important: typeof record.is_important === 'boolean' ? record.is_important : false,
    is_completed: typeof record.is_completed === 'boolean' ? record.is_completed : false,
  }
  return validateItemSchedule(restored)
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
 * アイテムを追加（カテゴリ参照および 3 状態整合性を同一トランザクション内で検証）
 * @param item - 追加するアイテム
 */
export async function addItem(item: Item): Promise<void> {
  const db = await getDB()
  const tx = db.transaction(['items', 'expenseCategories'], 'readwrite')
  await commitTransaction(tx, async () => {
    const validated = normalizeItem({ ...item })
    await tx.objectStore('items').add(
      await validateCategoryReference(validated, id => tx.objectStore('expenseCategories').get(id)),
    )
  })
}

/**
 * 単一 readwrite トランザクション内で最新レコードを読み取り、状態遷移・整合性検証・保存を原子的に実行する
 */
async function mutateItemInTransaction(
  id: string,
  mutator: (latest: Item) => Item,
): Promise<Item | undefined> {
  const db = await getDB()
  const tx = db.transaction(['items', 'expenseCategories'], 'readwrite')
  return commitTransaction(tx, async () => {
    const store = tx.objectStore('items')
    const current = await store.get(id)
    if (!current) return undefined
    const latest = normalizeItem(current)
    const nextItem = validateItemSchedule(mutator(latest))
    const checked = await validateCategoryReference(
      { ...nextItem } as Item,
      key => tx.objectStore('expenseCategories').get(key),
    )
    await store.put(checked)
    return normalizeItem(checked)
  })
}

/**
 * アイテムを更新
 * @param id - 更新するアイテムのID
 * @param changes - 更新するフィールド
 */
export async function updateItem(id: string, changes: ItemUpdateChanges): Promise<Item | undefined> {
  return mutateItemInTransaction(id, latest => validateItemSchedule({
    ...latest,
    ...changes,
  }))
}

/**
 * 完了状態を単一トランザクション内で最新レコードに基づいて切り替える
 * - none: 完了時は now を executed_at に記録、取り消し時は executed_at を null に戻す
 * - date / datetime: 既存の executed_at は変更せず is_completed のみ切り替える
 */
export async function toggleItemCompleteInDB(id: string, now: Date = new Date()): Promise<Item | undefined> {
  return mutateItemInTransaction(id, (latest) => {
    const nextCompleted = !latest.is_completed
    if (latest.schedule_mode === 'none') {
      return {
        ...latest,
        is_completed: nextCompleted,
        executed_at: nextCompleted ? new Date(now.getTime()) : null,
      }
    }
    return {
      ...latest,
      is_completed: nextCompleted,
    }
  })
}

/**
 * 重要フラグを単一トランザクション内で最新レコードに基づいて切り替える
 */
export async function toggleItemImportantInDB(id: string): Promise<Item | undefined> {
  return mutateItemInTransaction(id, latest => ({
    ...latest,
    is_important: !latest.is_important,
  }))
}

/**
 * TODO カード簡易メニュー等からの予定変更を、最新レコードに対して共通ルールで原子的に実行する
 */
export async function transitionTodoScheduleInDB(
  id: string,
  intent: TodoScheduleIntent,
  now: Date = new Date(),
): Promise<Item> {
  const result = await mutateItemInTransaction(id, (latest) => {
    const plan = planScheduleTransition(latest, intent, now)
    return assertTransitionReady(plan)
  })
  if (!result) {
    throw new ItemScheduleTransitionError({
      code: 'ITEM_NOT_FOUND',
      i18nKey: '対象のアイテムが見つかりません',
    })
  }
  return result
}

/**
 * 編集モーダルからの保存を、最新レコードの is_completed 等を保護しつつ共通ルールで原子的に実行する
 */
export async function updateItemWithEditInDB(
  id: string,
  payload: ItemEditPayload,
  now: Date = new Date(),
): Promise<Item> {
  const result = await mutateItemInTransaction(id, (latest) => {
    const plan = applyItemEditTransition(latest, payload, now)
    return assertTransitionReady(plan)
  })
  if (!result) {
    throw new ItemScheduleTransitionError({
      code: 'ITEM_NOT_FOUND',
      i18nKey: '対象のアイテムが見つかりません',
    })
  }
  return result
}

/**
 * 指定されたタイトルと種別スコープに完全一致するアイテムのタイトルを
 * 単一の IndexedDB 書き込みトランザクションで原子的に一括更新する
 * - 確認時点の対象 ID スナップショット（expectedIds）と照合し、競合変更時は中断する
 * - 1件でも検証または書き込みに失敗した場合はトランザクション全体をロールバックする
 * - タイトル以外の既存フィールド（予定状態・食事ログ・支出カテゴリ・写真・備考等）は一切変更しない
 */
export async function bulkRenameItemTitlesInDB(
  options: BulkRenameItemTitlesOptions,
): Promise<BulkRenameItemTitlesResult> {
  const scope = options.scope ?? 'all'
  const validated = validateTitleRenameInput(options.sourceTitle, options.targetTitle, scope)
  const db = await getDB()
  const tx = db.transaction('items', 'readwrite')

  return commitTransaction(tx, async () => {
    const store = tx.store
    const matchedRawItems: Item[] = []

    // カーソルで1件ずつ走査し、非対象アイテム（写真等を含む）をメモリに溜め込まない
    let cursor = validated.scope === 'all'
      ? await store.openCursor()
      : await store.index('by-type').openCursor(validated.scope)

    while (cursor) {
      if (cursor.value.title === validated.sourceTitle) {
        matchedRawItems.push(cursor.value)
      }
      cursor = await cursor.continue()
    }

    // 確認ダイアログ表示時点のスナップショットID集合と一致しない場合は競合とみなして中断
    if (options.expectedIds !== undefined) {
      const expected = new Set(options.expectedIds)
      const isSameSet = matchedRawItems.length === expected.size
        && matchedRawItems.every(item => expected.has(item.id))
      if (!isSameSet) {
        throw new TitleNormalizationError(
          'CONCURRENT_TARGETS_CHANGED',
          '対象のデータが変更されました。件数を確認してやり直してください',
        )
      }
    }

    if (matchedRawItems.length === 0) {
      throw new TitleNormalizationError(
        'NO_MATCHING_ITEMS',
        '変更対象のアイテムが見つかりません',
      )
    }

    const updatedItems: Item[] = []
    for (const rawItem of matchedRawItems) {
      const latest = normalizeItem(rawItem)
      const nextItem = validateItemSchedule({
        ...latest,
        title: validated.targetTitle,
      })
      await store.put(nextItem)
      updatedItems.push(normalizeItem(nextItem))
    }

    return {
      updatedCount: updatedItems.length,
      sourceTitle: validated.sourceTitle,
      targetTitle: validated.targetTitle,
      scope: validated.scope,
      updatedItems,
    }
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
 * 日付範囲で日時指定アイテムを取得（by-scheduled-at インデックスを使用）
 * @param startDate - 開始日時（含む）
 * @param endDate - 終了日時（含まない）
 * @returns 範囲内のアイテムリスト
 */
export async function getItemsByDateRange(startDate: Date, endDate: Date): Promise<Item[]> {
  const db = await getDB()
  const range = IDBKeyRange.bound(startDate, endDate, false, true)
  const items = await db.getAllFromIndex('items', 'by-scheduled-at', range)
  return items.map(normalizeItem)
}

/**
 * 日時なし TODO 一覧を by-schedule-mode インデックスから取得する
 */
export async function getUnscheduledTodosFromDB(): Promise<Item[]> {
  const db = await getDB()
  const items = await db.getAllFromIndex('items', 'by-schedule-mode', 'none')
  return items.map(normalizeItem)
}

/**
 * 日時なしの未完了 TODO 件数を省メモリに取得する（カーソルで 1 件ずつ判定）
 */
export async function getUnscheduledPendingTodoCountFromDB(): Promise<number> {
  const db = await getDB()
  const tx = db.transaction('items', 'readonly')
  let count = 0
  let cursor = await tx.store.index('by-schedule-mode').openCursor('none')
  while (cursor) {
    const item = cursor.value
    if (item.type === 'todo' && !item.is_completed) {
      count += 1
    }
    cursor = await cursor.continue()
  }
  await tx.done
  return count
}

/**
 * 指定された実効日付に属する全アイテムを 3 インデックス併用で取得する
 * （日時指定: by-scheduled-at、日付のみ: by-scheduled-date、日時なし完了済み: by-executed-at）
 */
export async function getItemsByEffectiveDateFromDB(
  dateString: string,
  dateChangeLine: number,
): Promise<Item[]> {
  const db = await getDB()
  const startOfDay = getStartOfEffectiveDay(dateString, dateChangeLine)
  const endOfDay = getEndOfEffectiveDay(dateString, dateChangeLine)
  const dateTimeRange = IDBKeyRange.bound(startOfDay, endOfDay)

  const tx = db.transaction('items', 'readonly')
  const store = tx.store
  const [dateTimeRows, dateOnlyRows, executedRows] = await Promise.all([
    store.index('by-scheduled-at').getAll(dateTimeRange),
    store.index('by-scheduled-date').getAll(dateString),
    store.index('by-executed-at').getAll(dateTimeRange),
    tx.done,
  ])

  const byId = new Map<string, Item>()
  for (const row of dateOnlyRows) {
    const item = normalizeItem(row)
    if (item.schedule_mode === 'date') byId.set(item.id, item)
  }
  for (const row of dateTimeRows) {
    const item = normalizeItem(row)
    if (item.schedule_mode === 'datetime') byId.set(item.id, item)
  }
  for (const row of executedRows) {
    const item = normalizeItem(row)
    if (item.schedule_mode === 'none' && item.is_completed) {
      byId.set(item.id, item)
    }
  }

  return Array.from(byId.values()).sort(compareItemsForDailyList)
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
 * IndexedDB から取得した v11 プリセットの日付型を復元し、厳格に整合性を検証する。
 * 不正な schedule_mode や矛盾する time を黙って補完・修復しない。
 */
export function normalizePreset(preset: Preset): Preset {
  const record = preset as unknown as Record<string, unknown>
  const restored: Record<string, unknown> = {
    ...record,
    created_at: toDateIfPresent(record.created_at),
    notes: typeof record.notes === 'string' ? record.notes : '',
  }
  return validatePresetSchedule(restored)
}

/**
 * すべてのプリセットを取得
 * @returns すべてのプリセットリスト（作成日時の新しい順）
 */
export async function getAllPresets(): Promise<Preset[]> {
  const db = await getDB()
  const presets = await db.getAll('presets')
  return presets
    .map(normalizePreset)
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
  return preset ? normalizePreset(preset) : undefined
}

/**
 * プリセットを追加
 * @param preset - 追加するプリセット
 */
export async function addPreset(preset: Preset): Promise<void> {
  const db = await getDB()
  const tx = db.transaction(['presets', 'expenseCategories'], 'readwrite')
  await commitTransaction(tx, async () => {
    const validated = normalizePreset({ ...preset })
    await tx.objectStore('presets').add(
      await validateCategoryReference(validated, id => tx.objectStore('expenseCategories').get(id)),
    )
  })
}

/**
 * プリセットを更新
 * @param id - 更新するプリセットのID
 * @param changes - 更新するフィールド
 */
export async function updatePreset(id: string, changes: PresetUpdateChanges): Promise<Preset | undefined> {
  const db = await getDB()
  const tx = db.transaction(['presets', 'expenseCategories'], 'readwrite')
  return commitTransaction(tx, async () => {
    const store = tx.objectStore('presets')
    const current = await store.get(id)
    if (!current) return undefined
    const latest = normalizePreset(current)
    const merged = validatePresetSchedule({ ...latest, ...changes })
    const updated = await validateCategoryReference(
      { ...merged } as Preset,
      key => tx.objectStore('expenseCategories').get(key),
    )
    await store.put(updated)
    return normalizePreset(updated)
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
