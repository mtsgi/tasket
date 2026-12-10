import { v4 as uuidv4 } from 'uuid'
import type { BackupData } from '~/types/cloudBackup'
import type { AppSettings, DailyActivity, DayTitle, ExpenseCategory, HealthData, Item, Preset, Routine, RoutineLog } from '~/types/item'
import { commitTransaction, getDB, normalizeItem } from '~/utils/db'
import { assignCategory } from '~/utils/expenseCategoryDb'
import { categoryChartType, defaultExpenseCategories, expenseCategoryIcons, ExpenseCategoryError, sameCategoryDefinition, sortCategories } from '~/utils/expenseCategories'
import { calculateTotalSleepHours, normalizeSleepSessionsForDate } from '~/utils/sleepSessions'
import { parseDailyActivities } from '~/utils/streak'

const VERSION = 10
const backupStores = ['items', 'presets', 'expenseCategories', 'routines', 'routineLogs', 'dayTitles', 'appSettings', 'healthData', 'dailyActivities'] as const
const settingsId = 'app-settings'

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
    items: items.map(normalizeItem).map(item => ({
      ...item,
      scheduled_at: item.scheduled_at.toISOString(),
      executed_at: item.executed_at?.toISOString() ?? null,
      created_at: item.created_at.toISOString(),
    })),
    presets: presets.map(row => ({ ...row, created_at: isoDate(row.created_at) })),
    expenseCategories: sortCategories(categories),
    routines: routines.map(row => ({ ...row, created_at: isoDate(row.created_at) })),
    routineLogs: routineLogs.map(row => ({ ...row, completed_at: row.completed_at ? isoDate(row.completed_at) : null })),
    dayTitles: dayTitles.map(row => ({ ...row, created_at: isoDate(row.created_at) })),
    appSettings: appSettings.map(row => ({ ...row, updated_at: isoDate(row.updated_at) })),
    healthData: healthData.map(row => ({ ...row, created_at: isoDate(row.created_at), updated_at: isoDate(row.updated_at) })),
    dailyActivities: dailyActivities.map(row => ({ ...row, firstOpenedAt: isoDate(row.firstOpenedAt) })),
  }
}

function isoDate(value: Date) {
  return new Date(value).toISOString()
}

function invalidBackup(key = '無効なファイル形式です'): never {
  throw new ExpenseCategoryError(key)
}

function decodeDate(value: string) {
  if (typeof value !== 'string') return invalidBackup()
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? invalidBackup() : date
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

/** 日付・旧形式を変換し、書き込み前にすべてのカテゴリ参照を検証する。 */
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
  requireUniqueIds(hasCategories ? data.presets! : [])
  for (const record of [...data.items, ...(hasCategories ? data.presets! : [])]) {
    if (hasCategories && record.type === 'expense' && record.categoryId !== undefined
      && (typeof record.categoryId !== 'string' || !categoryIds.has(record.categoryId))) {
      return invalidBackup('バックアップに支出カテゴリの参照先がありません')
    }
  }

  return {
    items: data.items.map(row => assignCategory({
      ...row,
      is_completed: row.is_completed ?? false,
      is_important: row.is_important ?? false,
      notes: row.notes || '',
      scheduled_at: decodeDate(row.scheduled_at),
      executed_at: row.executed_at ? decodeDate(row.executed_at) : null,
      created_at: decodeDate(row.created_at),
    }, hasCategories ? row.categoryId : undefined)),
    presets: (hasCategories ? data.presets! : []).map(row => assignCategory({ ...row, created_at: decodeDate(row.created_at) }, row.categoryId)),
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

/** ファイル追加とクラウド置換を、参照のあるストアを含めて一度に保存する。 */
export async function applyBackupData(
  backup: PreparedBackup, mode: 'merge' | 'replace', resolutions: CategoryConflictResolution[] = [],
) {
  const db = await getDB()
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
        expenseCategoryChartType: backup.categories
          ? categoryChartType(row.expenseCategoryChartType)
          : localSettings?.expenseCategoryChartType,
      })
    }
    if (backup.categories && localSettings && !backup.settings.some(row => row.id === settingsId)) {
      await settings.put({ ...localSettings, expenseCategoryChartType: 'doughnut' })
    }
    for (const row of backup.health) await tx.objectStore('healthData').put(row)
    for (const row of backup.activities) await tx.objectStore('dailyActivities').put(row)
  })
}
