import { v4 as uuidv4 } from 'uuid'
import type { BackupData, SerializedItem, SerializedPreset } from '~/types/cloudBackup'
import type { AppSettings, DailyActivity, DayTitle, ExpenseCategory, HealthData, Item, Preset, Routine, RoutineLog } from '~/types/item'
import {
  BackupCodecError,
  MAX_BACKUP_UNCOMPRESSED_BYTES,
  throwIfAborted,
  utf8ByteLength,
  type BackupProgress,
} from '~/utils/backupCodec'
import { commitTransaction, getDB, normalizeItem, normalizePreset } from '~/utils/db'
import { assignCategory } from '~/utils/expenseCategoryDb'
import { categoryChartType, defaultExpenseCategories, expenseCategoryIcons, ExpenseCategoryError, sameCategoryDefinition, sortCategories } from '~/utils/expenseCategories'
import { validateItemSchedule, validatePresetSchedule } from '~/utils/itemSchedule'
import { calculateTotalSleepHours, normalizeSleepSessionsForDate } from '~/utils/sleepSessions'
import { parseDailyActivities } from '~/utils/streak'

const VERSION = 11
const backupStores = ['items', 'presets', 'expenseCategories', 'routines', 'routineLogs', 'dayTitles', 'appSettings', 'healthData', 'dailyActivities'] as const
const settingsId = 'app-settings'
const DEFAULT_SNAPSHOT_CHUNK_BYTES = 4 * 1024 * 1024

function serializeItem(raw: Item): SerializedItem {
  const item = normalizeItem(raw)
  if (item.schedule_mode === 'datetime') {
    return {
      ...item,
      schedule_mode: 'datetime',
      scheduled_at: item.scheduled_at.toISOString(),
      scheduled_date: null,
      executed_at: item.executed_at?.toISOString() ?? null,
      created_at: item.created_at.toISOString(),
    }
  }
  if (item.schedule_mode === 'date') {
    return {
      ...item,
      schedule_mode: 'date',
      scheduled_at: null,
      scheduled_date: item.scheduled_date,
      executed_at: item.executed_at?.toISOString() ?? null,
      created_at: item.created_at.toISOString(),
    }
  }
  return {
    ...item,
    schedule_mode: 'none',
    scheduled_at: null,
    scheduled_date: null,
    executed_at: item.executed_at?.toISOString() ?? null,
    created_at: item.created_at.toISOString(),
  }
}

function serializePreset(raw: Preset): SerializedPreset {
  const preset = normalizePreset(raw)
  return {
    ...preset,
    created_at: preset.created_at.toISOString(),
  }
}

function sanitizeAppSettingsForBackup(row: AppSettings) {
  return {
    ...row,
    // 生体認証設定は端末固有のためバックアップに含めない
    biometricEnabled: false,
    biometricCredentialId: null,
    updated_at: isoDate(row.updated_at),
  }
}

/** JSONとクラウドで同じ時点の支出・カテゴリ・プリセットを読み取る。 */
export async function createBackupData(): Promise<BackupData> {
  const db = await getDB()
  const tx = db.transaction(backupStores, 'readonly')
  const [items, presets, categories, routines, routineLogs, dayTitles, appSettings, healthData, dailyActivities] = await Promise.all([
    tx.objectStore('items').getAll(),
    tx.objectStore('presets').getAll(),
    tx.objectStore('expenseCategories').getAll(),
    tx.objectStore('routines').getAll(),
    tx.objectStore('routineLogs').getAll(),
    tx.objectStore('dayTitles').getAll(),
    tx.objectStore('appSettings').getAll(),
    tx.objectStore('healthData').getAll(),
    tx.objectStore('dailyActivities').getAll(),
    tx.done,
  ])
  return {
    version: VERSION,
    exportedAt: new Date().toISOString(),
    items: items.map(serializeItem),
    presets: presets.map(serializePreset),
    expenseCategories: sortCategories(categories),
    routines: routines.map(row => ({ ...row, created_at: isoDate(row.created_at) })),
    routineLogs: routineLogs.map(row => ({ ...row, completed_at: row.completed_at ? isoDate(row.completed_at) : null })),
    dayTitles: dayTitles.map(row => ({ ...row, created_at: isoDate(row.created_at) })),
    appSettings: appSettings.map(sanitizeAppSettingsForBackup),
    healthData: healthData.map(row => ({ ...row, created_at: isoDate(row.created_at), updated_at: isoDate(row.updated_at) })),
    dailyActivities: dailyActivities.map(row => ({ ...row, firstOpenedAt: isoDate(row.firstOpenedAt) })),
  }
}

export interface BackupSnapshotBlobParts {
  blobParts: Array<Blob | null>
  itemCount: number
  uncompressedBytes: number
  exportedAt: string
}

/**
 * 全9ストアを単一 readonly トランザクション内で原子的に読み取り、
 * items は openCursor() で1件ずつ走査しながら 4MiB 単位のコンパクト JSON Blob パーツへ分割する。
 *
 * - トランザクション内で非 IDB の非同期処理を行わないため TransactionInactiveError を起こさず、
 *   別タブの追加・編集・削除・カテゴリ変更から完全に隔離された単一時点スナップショットを保証する。
 * - ヘッダー・区切り文字・全9ストアを含む厳密な UTF-8 バイト数を逐次計測し、
 *   maxUncompressedBytes（既定 512 MiB）を超過した場合は復元不能バックアップの生成を防ぐため即時中止する。
 */
export async function createBackupSnapshotBlobParts(options: {
  maxUncompressedBytes?: number
  chunkBytes?: number
  signal?: AbortSignal
  onProgress?: (progress: BackupProgress) => void
} = {}): Promise<BackupSnapshotBlobParts> {
  const maxUncompressedBytes = options.maxUncompressedBytes ?? MAX_BACKUP_UNCOMPRESSED_BYTES
  const chunkBytes = options.chunkBytes ?? DEFAULT_SNAPSHOT_CHUNK_BYTES
  const { signal, onProgress } = options

  throwIfAborted(signal)

  const exportedAt = new Date().toISOString()
  const db = await getDB()
  const tx = db.transaction(backupStores, 'readonly')
  const txSettled = tx.done.catch(() => {})

  const abortTxSafely = () => {
    try {
      tx.abort()
    }
    catch {
      // 既に完了・中止済みの場合は無視
    }
  }

  let uncompressedBytes = 0
  let batch: string[] = []
  let batchBytes = 0
  const blobParts: Array<Blob | null> = []

  const pushText = (text: string) => {
    const bytes = utf8ByteLength(text)
    uncompressedBytes += bytes
    if (uncompressedBytes > maxUncompressedBytes) {
      abortTxSafely()
      throw new BackupCodecError('SIZE_LIMIT_EXCEEDED', 'バックアップデータのサイズが上限を超えています')
    }
    batch.push(text)
    batchBytes += bytes
    if (batchBytes >= chunkBytes) {
      blobParts.push(new Blob(batch))
      batch = []
      batchBytes = 0
    }
  }

  try {
    const [totalItems, presets, categories, routines, routineLogs, dayTitles, appSettings, healthData, dailyActivities] = await Promise.all([
      tx.objectStore('items').count(),
      tx.objectStore('presets').getAll(),
      tx.objectStore('expenseCategories').getAll(),
      tx.objectStore('routines').getAll(),
      tx.objectStore('routineLogs').getAll(),
      tx.objectStore('dayTitles').getAll(),
      tx.objectStore('appSettings').getAll(),
      tx.objectStore('healthData').getAll(),
      tx.objectStore('dailyActivities').getAll(),
    ])

    if (signal?.aborted) {
      abortTxSafely()
      throwIfAborted(signal)
    }

    onProgress?.({
      stage: 'reading',
      indeterminate: false,
      percent: totalItems === 0 ? 100 : 0,
      processedItems: 0,
      totalItems,
    })

    pushText(`{"version":${VERSION},"exportedAt":${JSON.stringify(exportedAt)},"items":[`)

    let processedItems = 0
    let cursor = await tx.objectStore('items').openCursor()
    while (cursor) {
      if (signal?.aborted) {
        abortTxSafely()
        throwIfAborted(signal)
      }

      const serialized = serializeItem(cursor.value)
      pushText((processedItems > 0 ? ',' : '') + JSON.stringify(serialized))
      processedItems += 1

      if (onProgress && (processedItems % 16 === 0 || processedItems === totalItems)) {
        onProgress({
          stage: 'reading',
          indeterminate: false,
          percent: totalItems > 0 ? Math.min(100, Math.round((processedItems / totalItems) * 100)) : 100,
          processedItems,
          totalItems,
        })
      }

      cursor = await cursor.continue()
    }

    // 同一トランザクションで取得済みの残り8ストアと区切り文字・閉じ括弧を厳密にUTF-8計測しながら結合
    const metadataTail
      = `],"presets":${JSON.stringify(presets.map(serializePreset))}`
        + `,"expenseCategories":${JSON.stringify(sortCategories(categories))}`
        + `,"routines":${JSON.stringify(routines.map(row => ({ ...row, created_at: isoDate(row.created_at) })))}`
        + `,"routineLogs":${JSON.stringify(routineLogs.map(row => ({ ...row, completed_at: row.completed_at ? isoDate(row.completed_at) : null })))}`
        + `,"dayTitles":${JSON.stringify(dayTitles.map(row => ({ ...row, created_at: isoDate(row.created_at) })))}`
        + `,"appSettings":${JSON.stringify(appSettings.map(sanitizeAppSettingsForBackup))}`
        + `,"healthData":${JSON.stringify(healthData.map(row => ({ ...row, created_at: isoDate(row.created_at), updated_at: isoDate(row.updated_at) })))}`
        + `,"dailyActivities":${JSON.stringify(dailyActivities.map(row => ({ ...row, firstOpenedAt: isoDate(row.firstOpenedAt) })))}`
        + '}'

    pushText(metadataTail)

    if (batch.length > 0) {
      blobParts.push(new Blob(batch))
      batch = []
      batchBytes = 0
    }

    await tx.done

    return {
      blobParts,
      itemCount: processedItems,
      uncompressedBytes,
      exportedAt,
    }
  }
  catch (error) {
    abortTxSafely()
    await txSettled
    blobParts.fill(null)
    batch = []
    throw error
  }
}

function isoDate(value: Date) {
  return new Date(value).toISOString()
}

function invalidBackup(key = '無効なファイル形式です'): never {
  throw new ExpenseCategoryError(key)
}

function decodeDate(value: unknown): Date {
  if (typeof value !== 'string') return invalidBackup()
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? invalidBackup() : date
}

function decodeOptionalDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null
  return decodeDate(value)
}

function decodeBackupItem(row: SerializedItem, version: number, hasCategories: boolean): Item {
  const isV11OrLater = version >= 11
  const createdAt = decodeDate(row.created_at)
  const executedAt = isV11OrLater
    ? (row.executed_at === null ? null : decodeDate(row.executed_at))
    : decodeOptionalDate(row.executed_at)

  let scheduleFields: Record<string, unknown>
  if (!isV11OrLater) {
    // v1〜v10 互換変換パス（明示的に旧形式を datetime へ変換）
    scheduleFields = {
      schedule_mode: 'datetime',
      scheduled_at: decodeDate(row.scheduled_at),
      scheduled_date: null,
    }
  }
  else {
    // v11 以降は schedule_mode 必須・欠損や矛盾を黙って補完しない
    const mode = row.schedule_mode
    if (mode === 'datetime') {
      scheduleFields = {
        schedule_mode: 'datetime',
        scheduled_at: decodeDate(row.scheduled_at),
        scheduled_date: row.scheduled_date,
      }
    }
    else if (mode === 'date') {
      scheduleFields = {
        schedule_mode: 'date',
        scheduled_at: row.scheduled_at,
        scheduled_date: row.scheduled_date,
      }
    }
    else if (mode === 'none') {
      scheduleFields = {
        schedule_mode: 'none',
        scheduled_at: row.scheduled_at,
        scheduled_date: row.scheduled_date,
      }
    }
    else {
      scheduleFields = {
        schedule_mode: mode,
        scheduled_at: row.scheduled_at,
        scheduled_date: row.scheduled_date,
      }
    }
  }

  const candidate = assignCategory({
    ...row,
    ...scheduleFields,
    is_completed: row.is_completed ?? false,
    is_important: row.is_important ?? false,
    notes: row.notes || '',
    executed_at: executedAt,
    created_at: createdAt,
  }, hasCategories ? row.categoryId : undefined)

  return validateItemSchedule(candidate)
}

function decodeBackupPreset(row: SerializedPreset, version: number): Preset {
  const isV11OrLater = version >= 11
  const candidate = assignCategory({
    ...row,
    schedule_mode: isV11OrLater ? row.schedule_mode : 'datetime',
    time: row.time,
    notes: row.notes || '',
    created_at: decodeDate(row.created_at),
  }, row.categoryId)

  return validatePresetSchedule(candidate)
}

function requireUniqueIds<T extends { id: string }>(records: T[]) {
  const ids = new Set<string>()
  for (const record of records) {
    if (!record || typeof record.id !== 'string' || !record.id || ids.has(record.id)) return invalidBackup()
    ids.add(record.id)
  }
}

export interface PreparedBackup {
  items: Item[]
  presets: Preset[]
  categories?: ExpenseCategory[]
  routines: Routine[]
  routineLogs: RoutineLog[]
  dayTitles: DayTitle[]
  settings: AppSettings[]
  health: HealthData[]
  activities: DailyActivity[]
}

/** 日付・旧形式を変換し、書き込み前にすべてのカテゴリ参照・予定状態整合性を検証する。 */
export function prepareBackupData(input: unknown): PreparedBackup {
  const data = input as BackupData | null
  if (!data || !Number.isInteger(data.version) || data.version < 1 || data.version > VERSION || !Array.isArray(data.items)) {
    return invalidBackup()
  }
  for (const rows of [data.routines, data.routineLogs, data.dayTitles, data.appSettings, data.healthData]) {
    if (rows !== undefined && !Array.isArray(rows)) return invalidBackup()
  }

  const activities = parseDailyActivities(data.dailyActivities)
  const hasCategories = data.version >= 10
  const categories = hasCategories ? data.expenseCategories : undefined
  if (hasCategories && (!Array.isArray(categories) || !Array.isArray(data.presets))) return invalidBackup()
  const categoryIds = new Set<string>()
  if (categories) {
    requireUniqueIds(categories)
    for (const category of categories) {
      if (typeof category.name !== 'string' || !category.name.trim()
        || typeof category.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(category.color)
        || !expenseCategoryIcons.includes(category.icon) || !Number.isSafeInteger(category.order) || category.order < 0
        || (category.defaultName !== undefined
          && (category.defaultName !== category.name || !defaultExpenseCategories.some(entry => entry.defaultName === category.defaultName)))) {
        return invalidBackup('支出カテゴリの形式が無効です')
      }
      categoryIds.add(category.id)
    }
  }

  requireUniqueIds(data.items)
  const rawPresets = hasCategories ? data.presets! : []
  requireUniqueIds(rawPresets)
  if (hasCategories) {
    for (const record of data.items) {
      if (record.type === 'expense' && record.categoryId !== undefined
        && (typeof record.categoryId !== 'string' || !categoryIds.has(record.categoryId))) {
        return invalidBackup('バックアップに支出カテゴリの参照先がありません')
      }
    }
    for (const record of rawPresets) {
      if (record.type === 'expense' && record.categoryId !== undefined
        && (typeof record.categoryId !== 'string' || !categoryIds.has(record.categoryId))) {
        return invalidBackup('バックアップに支出カテゴリの参照先がありません')
      }
    }
  }

  return {
    items: data.items.map(row => decodeBackupItem(row, data.version, hasCategories)),
    presets: (hasCategories ? data.presets! : []).map(row => decodeBackupPreset(row, data.version)),
    categories: categories && sortCategories(categories),
    routines: (data.routines ?? []).map(row => ({ ...row, created_at: decodeDate(row.created_at) })),
    routineLogs: (data.routineLogs ?? []).map(row => ({
      ...row,
      status: data.version < 4
        ? ('is_completed' in row && row.is_completed ? 'achieved' : 'not_achieved')
        : row.status || 'unconfirmed',
      completed_at: row.completed_at ? decodeDate(row.completed_at) : null,
    })),
    dayTitles: (data.dayTitles ?? []).map(row => ({ ...row, created_at: decodeDate(row.created_at) })),
    settings: (data.appSettings ?? []).map(row => ({ ...row, updated_at: decodeDate(row.updated_at) })),
    health: (data.healthData ?? []).map((row) => {
      const sessions = row.sleepSessions !== undefined ? normalizeSleepSessionsForDate(row.date, row.sleepSessions) : undefined
      return {
        ...row,
        ...(sessions !== undefined ? { sleepSessions: sessions } : {}),
        ...(sessions?.length ? { sleepHours: calculateTotalSleepHours(sessions, row.date) } : {}),
        created_at: decodeDate(row.created_at),
        updated_at: decodeDate(row.updated_at),
      }
    }),
    activities,
  }
}

export interface CategoryConflict {
  local: ExpenseCategory
  incoming: ExpenseCategory
}

export interface CategoryConflictResolution extends CategoryConflict {
  choice: 'copy' | 'overwrite'
}

export class BackupCategoryConflictError extends ExpenseCategoryError {
  constructor() {
    super('支出カテゴリが変更されました。定義を確認してやり直してください')
  }
}

function hasOnlyInitialCategories(categories: ExpenseCategory[], itemCount: number, presetCount: number) {
  return itemCount === 0 && presetCount === 0 && categories.length === defaultExpenseCategories.length
    && defaultExpenseCategories.every(defaultCategory => categories.some(category =>
      category.id === defaultCategory.id && category.order === defaultCategory.order && sameCategoryDefinition(category, defaultCategory)))
}

function findCategoryConflicts(categories: ExpenseCategory[], incoming: ExpenseCategory[]): CategoryConflict[] {
  const byId = new Map(categories.map(category => [category.id, category]))
  return incoming.flatMap((category) => {
    const local = byId.get(category.id)
    return local && !sameCategoryDefinition(local, category) ? [{ local, incoming: category }] : []
  })
}

export async function getBackupCategoryConflicts(backup: PreparedBackup) {
  if (!backup.categories) return []
  const db = await getDB()
  const tx = db.transaction(['expenseCategories', 'items', 'presets'], 'readonly')
  const [categories, itemCount, presetCount] = await Promise.all([
    tx.objectStore('expenseCategories').getAll(),
    tx.objectStore('items').count(),
    tx.objectStore('presets').count(),
    tx.done,
  ])
  return hasOnlyInitialCategories(categories, itemCount, presetCount) ? [] : findCategoryConflicts(categories, backup.categories)
}

function mergeCategories(local: ExpenseCategory[], incoming: ExpenseCategory[], resolutions: CategoryConflictResolution[]) {
  const conflicts = findCategoryConflicts(local, incoming)
  const choices = new Map(resolutions.map(resolution => [resolution.incoming.id, resolution]))
  if (choices.size !== conflicts.length || conflicts.some(({ local, incoming }) => {
    const choice = choices.get(incoming.id)
    return !choice || !sameCategoryDefinition(choice.local, local) || !sameCategoryDefinition(choice.incoming, incoming)
  })) {
    throw new BackupCategoryConflictError()
  }

  const byId = new Map(local.map(category => [category.id, category]))
  const changes: ExpenseCategory[] = []
  const remappedIds = new Map<string, string>()
  let order = Math.max(-1, ...local.map(category => category.order))
  for (const category of incoming) {
    const existing = byId.get(category.id)
    const choice = choices.get(category.id)?.choice
    if (!existing || choice === 'copy') {
      const id = existing ? uuidv4() : category.id
      changes.push({ ...category, id, order: ++order })
      if (existing) remappedIds.set(category.id, id)
    }
    else if (choice === 'overwrite') {
      changes.push({ ...category, order: existing.order })
    }
  }
  return { changes, remappedIds }
}

/**
 * DB反映完了後に検証済みオブジェクトの配列参照を空にし、Piniaストア再読込前の到達可能集合を縮小する。
 * 注: JSエンジンのGC回収を即時強制するものではなく、参照解放によりGC対象化を早める。
 */
export function releasePreparedBackupReferences(backup: PreparedBackup): void {
  backup.items.length = 0
  backup.presets.length = 0
  if (backup.categories) backup.categories.length = 0
  backup.routines.length = 0
  backup.routineLogs.length = 0
  backup.dayTitles.length = 0
  backup.settings.length = 0
  backup.health.length = 0
  backup.activities.length = 0
}

/** ファイル追加とクラウド置換を、参照のあるストアを含めて一度に保存する。 */
export async function applyBackupData(
  backup: PreparedBackup,
  mode: 'merge' | 'replace',
  resolutions: CategoryConflictResolution[] = [],
  options: { signal?: AbortSignal } = {},
) {
  // DB書き込み開始直前にもキャンセル状態を確認し、中断済みなら一切書き込まない
  throwIfAborted(options.signal)
  const db = await getDB()
  throwIfAborted(options.signal)
  const tx = db.transaction(backupStores, 'readwrite')
  await commitTransaction(tx, async () => {
    const categories = tx.objectStore('expenseCategories')
    const items = tx.objectStore('items')
    const presets = tx.objectStore('presets')
    const settings = tx.objectStore('appSettings')
    const [localCategories, itemCount, presetCount, localSettings] = await Promise.all([
      categories.getAll(), items.count(), presets.count(), settings.get(settingsId),
    ])
    const replace = mode === 'replace'
    const replaceCategories = backup.categories !== undefined && (replace || hasOnlyInitialCategories(localCategories, itemCount, presetCount))
    const merged = backup.categories && !replaceCategories
      ? mergeCategories(localCategories, backup.categories, resolutions)
      : undefined
    if (replaceCategories && !replace && resolutions.length) throw new BackupCategoryConflictError()

    if (replace) {
      await Promise.all([
        items.clear(), presets.clear(),
        tx.objectStore('routines').clear(), tx.objectStore('routineLogs').clear(), tx.objectStore('dayTitles').clear(),
        tx.objectStore('healthData').clear(), tx.objectStore('dailyActivities').clear(),
      ])
    }
    if (replaceCategories) await categories.clear()

    const categoryId = (id: string | undefined) => id ? merged?.remappedIds.get(id) ?? id : undefined
    for (const category of merged?.changes ?? backup.categories ?? []) await categories.put(category)
    for (const item of backup.items) await items.add(assignCategory(item, categoryId(item.categoryId)))
    for (const preset of backup.presets) await presets.add(assignCategory(preset, categoryId(preset.categoryId)))

    const routines = tx.objectStore('routines')
    const logs = tx.objectStore('routineLogs')
    const titles = tx.objectStore('dayTitles')
    const routineIds = new Map<string, string>()
    let routineOrder = await routines.count()
    for (const routine of backup.routines) {
      const id = replace ? routine.id : uuidv4()
      routineIds.set(routine.id, id)
      await routines.add(replace ? routine : { ...routine, id, order: routineOrder++ })
    }
    for (const log of backup.routineLogs) {
      const routineId = routineIds.get(log.routineId)
      if (!replace && routineId) await logs.add({ ...log, id: uuidv4(), routineId })
      else await logs.put(log)
    }
    for (const title of backup.dayTitles) {
      const existing = replace ? undefined : await titles.index('by-date').get(title.date)
      await titles.put(existing ? { ...existing, title: title.title } : title)
    }
    for (const row of backup.settings) {
      await settings.put({
        ...row,
        // バックアップ復元時は同一端末であっても生体認証を常に無効化する
        biometricEnabled: false,
        biometricCredentialId: null,
        expenseCategoryChartType: backup.categories
          ? categoryChartType(row.expenseCategoryChartType)
          : localSettings?.expenseCategoryChartType,
      })
    }
    if (localSettings && !backup.settings.some(row => row.id === settingsId)) {
      const needsChartTypeReset = Boolean(backup.categories)
      const needsBiometricClear = Boolean(localSettings.biometricEnabled || localSettings.biometricCredentialId !== null)
      if (needsChartTypeReset || needsBiometricClear) {
        await settings.put({
          ...localSettings,
          biometricEnabled: false,
          biometricCredentialId: null,
          ...(needsChartTypeReset ? { expenseCategoryChartType: 'doughnut' as const } : {}),
        })
      }
    }
    for (const row of backup.health) await tx.objectStore('healthData').put(row)
    for (const row of backup.activities) await tx.objectStore('dailyActivities').put(row)
  })
}
