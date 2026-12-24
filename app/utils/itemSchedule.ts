/**
 * アイテム・プリセットの予定状態（none / date / datetime）共通ユーティリティ
 * - 厳格なバリデーション（不正状態の黙殺・自動修復を禁止）
 * - 編集フォーム・簡易予定設定メニュー・IndexedDB トランザクション共通の状態遷移エンジン
 * - 日付変更線を考慮した日単位の集計日判定（単一情報源・二重集計防止）
 * - Invalid Date / 1970 年を発生させない安全なソート・エクスポート整形
 */
import dayjs from 'dayjs'
import type {
  CompletedAtConfirmation,
  ExecutedAtClearConfirmation,
  Item,
  ItemEditPayload,
  ItemType,
  Preset,
  ScheduleMode,
  TodoScheduleIntent,
} from '~/types/item'
import { addDays, formatDate, formatTime, getEffectiveDateForTime, parseDate } from '~/utils/dateHelpers'

export type TodoSortKey = 'created_desc' | 'created_asc' | 'scheduled_asc' | 'title_asc' | 'important_first'

export type ItemScheduleErrorCode
  = | 'INVALID_TYPE'
    | 'INVALID_SCHEDULE_MODE'
    | 'NON_TODO_REQUIRES_DATETIME'
    | 'MEAL_LOG_REQUIRES_DATE'
    | 'INVALID_SCHEDULED_AT'
    | 'INVALID_SCHEDULED_DATE'
    | 'CONTRADICTORY_SCHEDULE_FIELDS'
    | 'UNSCHEDULED_COMPLETED_REQUIRES_EXECUTED_AT'
    | 'UNSCHEDULED_PENDING_FORBIDS_EXECUTED_AT'
    | 'INVALID_EXECUTED_AT'
    | 'INVALID_CREATED_AT'
    | 'INVALID_PRESET_TIME'
    | 'CONTRADICTORY_PRESET_TIME'

export class ItemScheduleError extends Error {
  readonly code: ItemScheduleErrorCode
  readonly i18nKey: string

  constructor(code: ItemScheduleErrorCode, i18nKey: string) {
    super(i18nKey)
    this.name = 'ItemScheduleError'
    this.code = code
    this.i18nKey = i18nKey
  }
}

export type ScheduleTransitionConflictCode
  = | 'ITEM_NOT_FOUND'
    | 'NON_TODO_REQUIRES_DATETIME'
    | 'MEAL_LOG_REQUIRES_DATE'
    | 'UNSCHEDULED_PENDING_FORBIDS_EXECUTED_AT'
    | 'CONCURRENT_STATE_CHANGED'
    | 'NEEDS_COMPLETED_AT'
    | 'NEEDS_CLEAR_EXECUTED_AT_CONFIRMATION'

export class ItemScheduleTransitionError extends Error {
  readonly code: ScheduleTransitionConflictCode
  readonly i18nKey: string
  readonly latestItem?: Item
  readonly suggestedExecutedAt?: Date
  readonly existingExecutedAt?: Date

  constructor(options: {
    code: ScheduleTransitionConflictCode
    i18nKey: string
    latestItem?: Item
    suggestedExecutedAt?: Date
    existingExecutedAt?: Date
  }) {
    super(options.i18nKey)
    this.name = 'ItemScheduleTransitionError'
    this.code = options.code
    this.i18nKey = options.i18nKey
    this.latestItem = options.latestItem
    this.suggestedExecutedAt = options.suggestedExecutedAt
    this.existingExecutedAt = options.existingExecutedAt
  }
}

export type ScheduleTransitionPlan
  = | { status: 'ready', nextItem: Item }
    | {
      status: 'blocked'
      code:
        | 'NON_TODO_REQUIRES_DATETIME'
        | 'MEAL_LOG_REQUIRES_DATE'
        | 'UNSCHEDULED_PENDING_FORBIDS_EXECUTED_AT'
        | 'CONCURRENT_STATE_CHANGED'
      i18nKey: string
      latestItem: Item
    }
    | { status: 'needs_completed_at', latestItem: Item, suggestedExecutedAt: Date, i18nKey: string }
    | { status: 'needs_clear_executed_at_confirmation', latestItem: Item, existingExecutedAt: Date, i18nKey: string }

const CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const TIME_STRING_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

export function isItemType(value: unknown): value is ItemType {
  return value === 'todo' || value === 'expense' || value === 'income'
}

export function isScheduleMode(value: unknown): value is ScheduleMode {
  return value === 'none' || value === 'date' || value === 'datetime'
}

/** 暦日として実在する YYYY-MM-DD かを厳密に検証する（2026-02-30 等を拒否） */
export function isValidCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !CALENDAR_DATE_PATTERN.test(value)) return false
  const parsed = dayjs(value)
  return parsed.isValid() && parsed.format('YYYY-MM-DD') === value
}

/** HH:mm（00:00〜23:59）形式かを厳密に検証する */
export function isValidTimeString(value: unknown): value is string {
  return typeof value === 'string' && TIME_STRING_PATTERN.test(value)
}

export function isValidDateInstance(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime())
}

export function hasMealLog(item: { mealLog?: unknown }): boolean {
  return item.mealLog !== undefined
}

/**
 * アイテムの 3 予定状態・種別・食事ログ・完了日時の整合性を厳格に検証する。
 * 不正データを暗黙修復せず、明示的に ItemScheduleError を送出する。
 */
export function validateItemSchedule(candidate: unknown): Item {
  if (!candidate || typeof candidate !== 'object') {
    throw new ItemScheduleError('INVALID_SCHEDULE_MODE', '予定設定の形式が無効です')
  }

  const record = candidate as Record<string, unknown>

  if (!isItemType(record.type)) {
    throw new ItemScheduleError('INVALID_TYPE', 'アイテム種別が無効です')
  }

  if (!isScheduleMode(record.schedule_mode)) {
    throw new ItemScheduleError('INVALID_SCHEDULE_MODE', '予定設定の形式が無効です')
  }

  if (!isValidDateInstance(record.created_at)) {
    throw new ItemScheduleError('INVALID_CREATED_AT', '作成日時が無効です')
  }

  if (record.executed_at !== null && !isValidDateInstance(record.executed_at)) {
    throw new ItemScheduleError('INVALID_EXECUTED_AT', '実行日時が無効です')
  }

  if (record.type !== 'todo' && record.schedule_mode !== 'datetime') {
    throw new ItemScheduleError('NON_TODO_REQUIRES_DATETIME', '支出・収入は日付と時刻の指定が必須です')
  }

  if (record.mealLog !== undefined && record.schedule_mode === 'none') {
    throw new ItemScheduleError('MEAL_LOG_REQUIRES_DATE', '食事ログ付きTODOには日付の指定が必要です')
  }

  if (record.schedule_mode === 'datetime') {
    if (!isValidDateInstance(record.scheduled_at)) {
      throw new ItemScheduleError('INVALID_SCHEDULED_AT', '予定日時が無効です')
    }
    if (record.scheduled_date !== null) {
      throw new ItemScheduleError('CONTRADICTORY_SCHEDULE_FIELDS', '予定設定の日付と日時が矛盾しています')
    }
  }
  else if (record.schedule_mode === 'date') {
    if (!isValidCalendarDate(record.scheduled_date)) {
      throw new ItemScheduleError('INVALID_SCHEDULED_DATE', '予定日付が無効です')
    }
    if (record.scheduled_at !== null) {
      throw new ItemScheduleError('CONTRADICTORY_SCHEDULE_FIELDS', '予定設定の日付と日時が矛盾しています')
    }
  }
  else {
    // schedule_mode === 'none'
    if (record.scheduled_at !== null || record.scheduled_date !== null) {
      throw new ItemScheduleError('CONTRADICTORY_SCHEDULE_FIELDS', '日時なしTODOに予定日付または予定日時が含まれています')
    }
    if (record.is_completed === true && !isValidDateInstance(record.executed_at)) {
      throw new ItemScheduleError('UNSCHEDULED_COMPLETED_REQUIRES_EXECUTED_AT', '完了済みの日時なしTODOには完了日時が必要です')
    }
    if (record.is_completed !== true && record.executed_at !== null) {
      throw new ItemScheduleError('UNSCHEDULED_PENDING_FORBIDS_EXECUTED_AT', '未完了の日時なしTODOに実行日時は設定できません')
    }
  }

  return candidate as Item
}

/**
 * プリセットの 3 予定状態・種別・時刻形式を厳格に検証する。
 */
export function validatePresetSchedule(candidate: unknown): Preset {
  if (!candidate || typeof candidate !== 'object') {
    throw new ItemScheduleError('INVALID_SCHEDULE_MODE', 'プリセットの予定設定が無効です')
  }

  const record = candidate as Record<string, unknown>

  if (!isItemType(record.type)) {
    throw new ItemScheduleError('INVALID_TYPE', 'アイテム種別が無効です')
  }

  if (!isScheduleMode(record.schedule_mode)) {
    throw new ItemScheduleError('INVALID_SCHEDULE_MODE', 'プリセットの予定設定が無効です')
  }

  if (!isValidDateInstance(record.created_at)) {
    throw new ItemScheduleError('INVALID_CREATED_AT', '作成日時が無効です')
  }

  if (record.type !== 'todo' && record.schedule_mode !== 'datetime') {
    throw new ItemScheduleError('NON_TODO_REQUIRES_DATETIME', '支出・収入のプリセットは時刻指定が必須です')
  }

  if (record.schedule_mode === 'datetime') {
    if (!isValidTimeString(record.time)) {
      throw new ItemScheduleError('INVALID_PRESET_TIME', 'プリセットの時刻形式が無効です')
    }
  }
  else {
    if (record.time !== null) {
      throw new ItemScheduleError('CONTRADICTORY_PRESET_TIME', '時刻なしのプリセットに時刻が含まれています')
    }
  }

  return candidate as Preset
}

/** 未完了 TODO の実績日時クリア確認スナップショットを生成する */
export function createExecutedAtClearConfirmation(
  executedAt: Date,
  isCompleted: boolean,
): ExecutedAtClearConfirmation {
  return {
    executedAtMs: executedAt.getTime(),
    isCompleted,
  }
}

/** 完了済み TODO（executed_at: null）の完了日時確定確認スナップショットを生成する */
export function createCompletedAtConfirmation(
  executedAt: Date | null,
  isCompleted: boolean,
): CompletedAtConfirmation {
  return {
    executedAtMs: executedAt ? executedAt.getTime() : null,
    isCompleted,
  }
}

/**
 * 完了済み TODO（executed_at: null）の予定解除に伴う完了日時確定確認を最新レコードに対して検証する。
 * - 確認開始時点の完了状態または実績日時が最新レコードと異なる場合は上書きせず再確認を要求する。
 */
function evaluateCompletedAtConfirmation(
  latestItem: Item,
  confirmation: CompletedAtConfirmation | undefined,
): ScheduleTransitionPlan | null {
  if (!confirmation) return null
  if (latestItem.is_completed !== confirmation.isCompleted) {
    return {
      status: 'blocked',
      code: 'CONCURRENT_STATE_CHANGED',
      i18nKey: '他のタブでアイテムの状態が変更されました。最新の内容を確認して再度操作してください',
      latestItem,
    }
  }
  const latestExecutedAtMs = latestItem.executed_at ? latestItem.executed_at.getTime() : null
  if (latestExecutedAtMs !== confirmation.executedAtMs) {
    return {
      status: 'blocked',
      code: 'CONCURRENT_STATE_CHANGED',
      i18nKey: '他のタブで実行日時が設定されたため、最新の内容を確認して再度操作してください',
      latestItem,
    }
  }
  return null
}

/**
 * 未完了 TODO を日時なしへ変更する際の実績日時クリア確認を最新レコードに対して検証する。
 * - 確認時点の完了状態または実績日時（ミリ秒精度）が最新レコードと一致しない場合は削除せず再確認・競合を返す。
 */
function evaluatePendingClearConfirmation(
  latestItem: Item,
  confirmation: ExecutedAtClearConfirmation | undefined,
  pendingDraftExecutedAt: Date | null,
): ScheduleTransitionPlan | null {
  if (confirmation) {
    if (latestItem.is_completed !== confirmation.isCompleted || latestItem.executed_at === null) {
      return {
        status: 'blocked',
        code: 'CONCURRENT_STATE_CHANGED',
        i18nKey: '他のタブでアイテムの状態が変更されました。最新の内容を確認して再度操作してください',
        latestItem,
      }
    }
    if (latestItem.executed_at.getTime() !== confirmation.executedAtMs) {
      return {
        status: 'needs_clear_executed_at_confirmation',
        latestItem,
        existingExecutedAt: new Date(latestItem.executed_at.getTime()),
        i18nKey: '他のタブで実行日時が変更されたため、最新の実行日時を確認して再度承認してください',
      }
    }
    return null
  }

  if (latestItem.executed_at !== null) {
    return {
      status: 'needs_clear_executed_at_confirmation',
      latestItem,
      existingExecutedAt: new Date(latestItem.executed_at.getTime()),
      i18nKey: '日時なしに変更すると、設定済みの実行日時がクリアされます。続行しますか？',
    }
  }

  if (pendingDraftExecutedAt !== null) {
    return {
      status: 'needs_clear_executed_at_confirmation',
      latestItem,
      existingExecutedAt: new Date(pendingDraftExecutedAt.getTime()),
      i18nKey: '日時なしに変更すると、設定済みの実行日時がクリアされます。続行しますか？',
    }
  }

  return null
}

/**
 * TODO 予定状態の遷移計画を最新レコードに対して評価する（純粋関数）。
 * - 完了済み＋既存 executed_at あり → 秒・ミリ秒まで維持して解除
 * - 完了済み＋既存 executed_at なし → 自動補完せず needs_completed_at を返却、確定時は確認開始時スナップショットと照合
 * - 未完了＋手動 executed_at あり → 確認スナップショット一致時のみクリア、不一致・未確認は再確認を要求
 * - 食事ログあり → none 変更を blocked で拒否（暗黙削除しない）
 */
export function planScheduleTransition(
  currentItem: Item,
  intent: TodoScheduleIntent,
  now: Date = new Date(),
): ScheduleTransitionPlan {
  if (currentItem.type !== 'todo' && intent.schedule_mode !== 'datetime') {
    return {
      status: 'blocked',
      code: 'NON_TODO_REQUIRES_DATETIME',
      i18nKey: '支出・収入は日付と時刻の指定が必須です',
      latestItem: currentItem,
    }
  }

  if (intent.schedule_mode === 'none') {
    if (hasMealLog(currentItem)) {
      return {
        status: 'blocked',
        code: 'MEAL_LOG_REQUIRES_DATE',
        i18nKey: '食事ログ付きTODOは予定を解除できません。先に食事ログを削除してください',
        latestItem: currentItem,
      }
    }

    if (
      intent.clearExecutedAtConfirmation
      && currentItem.is_completed !== intent.clearExecutedAtConfirmation.isCompleted
    ) {
      return {
        status: 'blocked',
        code: 'CONCURRENT_STATE_CHANGED',
        i18nKey: '他のタブでアイテムの状態が変更されました。最新の内容を確認して再度操作してください',
        latestItem: currentItem,
      }
    }

    if (intent.completedAt !== undefined || intent.completedAtConfirmation !== undefined) {
      const completedCheck = evaluateCompletedAtConfirmation(
        currentItem,
        intent.completedAtConfirmation ?? createCompletedAtConfirmation(null, true),
      )
      if (completedCheck) return completedCheck
    }

    if (currentItem.is_completed) {
      const completedAt = intent.completedAt ?? currentItem.executed_at
      if (!completedAt || !isValidDateInstance(completedAt)) {
        return {
          status: 'needs_completed_at',
          latestItem: currentItem,
          suggestedExecutedAt: new Date(now.getTime()),
          i18nKey: '完了済みTODOの予定を解除するには完了日時を指定してください',
        }
      }

      const nextItem: Item = validateItemSchedule({
        ...currentItem,
        type: 'todo',
        schedule_mode: 'none',
        scheduled_at: null,
        scheduled_date: null,
        executed_at: new Date(completedAt.getTime()),
        mealLog: undefined,
      })
      return { status: 'ready', nextItem }
    }

    // 未完了 TODO: 確認スナップショット（実績日時・完了状態）を最新レコードと照合
    const pendingCheck = evaluatePendingClearConfirmation(
      currentItem,
      intent.clearExecutedAtConfirmation,
      null,
    )
    if (pendingCheck) return pendingCheck

    const nextItem: Item = validateItemSchedule({
      ...currentItem,
      type: 'todo',
      schedule_mode: 'none',
      scheduled_at: null,
      scheduled_date: null,
      executed_at: null,
      mealLog: undefined,
    })
    return { status: 'ready', nextItem }
  }

  if (intent.schedule_mode === 'date') {
    if (!isValidCalendarDate(intent.scheduled_date)) {
      throw new ItemScheduleError('INVALID_SCHEDULED_DATE', '予定日付が無効です')
    }
    const nextItem: Item = validateItemSchedule({
      ...currentItem,
      type: 'todo',
      schedule_mode: 'date',
      scheduled_at: null,
      scheduled_date: intent.scheduled_date,
    })
    return { status: 'ready', nextItem }
  }

  // intent.schedule_mode === 'datetime'
  if (!isValidDateInstance(intent.scheduled_at)) {
    throw new ItemScheduleError('INVALID_SCHEDULED_AT', '予定日時が無効です')
  }
  const nextItem: Item = validateItemSchedule({
    ...currentItem,
    schedule_mode: 'datetime',
    scheduled_at: new Date(intent.scheduled_at.getTime()),
    scheduled_date: null,
  })
  return { status: 'ready', nextItem }
}

/**
 * 編集モーダルからの部分更新パッチを最新レコード（IndexedDB）に対して評価する（純粋関数）。
 * - 未変更フィールドは最新レコードの値をそのまま保持し、別タブの並行更新を上書きしない。
 * - 実績日時を明示編集していない場合は秒・ミリ秒まで元の値を保持する。
 * - planScheduleTransition と同一の遷移・削除確認・完了日時確定確認・競合再検証ルールを適用する。
 */
export function applyItemEditTransition(
  latestItem: Item,
  payload: ItemEditPayload,
  now: Date = new Date(),
): ScheduleTransitionPlan {
  const nextType = payload.type ?? latestItem.type
  const nextTitle = payload.title !== undefined ? payload.title : latestItem.title
  const nextAmount = nextType === 'todo'
    ? 0
    : (payload.amount !== undefined ? payload.amount : latestItem.amount)
  const nextNotes = payload.notes !== undefined ? payload.notes : latestItem.notes
  const nextIsImportant = nextType === 'todo'
    ? (payload.is_important !== undefined ? payload.is_important : latestItem.is_important)
    : false

  const nextScheduleMode: ScheduleMode = payload.schedule
    ? payload.schedule.schedule_mode
    : latestItem.schedule_mode
  const nextScheduledAt: Date | null = payload.schedule
    ? (payload.schedule.schedule_mode === 'datetime'
        ? new Date(payload.schedule.scheduled_at.getTime())
        : null)
    : (latestItem.schedule_mode === 'datetime'
        ? new Date(latestItem.scheduled_at.getTime())
        : null)
  const nextScheduledDate: string | null = payload.schedule
    ? (payload.schedule.schedule_mode === 'date' ? payload.schedule.scheduled_date : null)
    : (latestItem.schedule_mode === 'date' ? latestItem.scheduled_date : null)

  const nextMealLog = nextType === 'income'
    ? undefined
    : (payload.hasMealLogChange ? payload.mealLog : latestItem.mealLog)

  const nextPhotos = payload.hasPhotosChange
    ? (payload.photos && payload.photos.length > 0 ? [...payload.photos] : undefined)
    : (latestItem.photos && latestItem.photos.length > 0 ? [...latestItem.photos] : undefined)

  const nextCategoryId = nextType === 'expense'
    ? (payload.hasCategoryChange ? payload.categoryId : latestItem.categoryId)
    : undefined

  // 最新レコードと部分更新のマージ結果に対して種別・予定・食事ログの制約を再検証
  if (nextType !== 'todo' && nextScheduleMode !== 'datetime') {
    return {
      status: 'blocked',
      code: 'NON_TODO_REQUIRES_DATETIME',
      i18nKey: '支出・収入は日付と時刻の指定が必須です',
      latestItem,
    }
  }

  if (hasMealLog({ mealLog: nextMealLog }) && nextScheduleMode === 'none') {
    return {
      status: 'blocked',
      code: 'MEAL_LOG_REQUIRES_DATE',
      i18nKey: '食事ログ付きTODOは予定を解除できません。先に食事ログを削除してください',
      latestItem,
    }
  }

  // 実績日時: 明示編集されていない場合は最新レコードの秒・ミリ秒をそのまま保持する
  let nextExecutedAt: Date | null = payload.hasExecutedAtChange
    ? (payload.executed_at ? new Date(payload.executed_at.getTime()) : null)
    : (latestItem.executed_at ? new Date(latestItem.executed_at.getTime()) : null)

  if (nextScheduleMode === 'none') {
    if (
      payload.clearExecutedAtConfirmation
      && latestItem.is_completed !== payload.clearExecutedAtConfirmation.isCompleted
    ) {
      return {
        status: 'blocked',
        code: 'CONCURRENT_STATE_CHANGED',
        i18nKey: '他のタブでアイテムの状態が変更されました。最新の内容を確認して再度操作してください',
        latestItem,
      }
    }

    const completedCheck = evaluateCompletedAtConfirmation(
      latestItem,
      payload.completedAtConfirmation,
    )
    if (completedCheck) return completedCheck

    if (latestItem.is_completed) {
      if (!nextExecutedAt || !isValidDateInstance(nextExecutedAt)) {
        return {
          status: 'needs_completed_at',
          latestItem,
          suggestedExecutedAt: new Date(now.getTime()),
          i18nKey: '完了済みTODOの予定を解除するには完了日時を指定してください',
        }
      }
      nextExecutedAt = new Date(nextExecutedAt.getTime())
    }
    else {
      // 既に日時なし未完了となっているレコードへ実行日時を設定しようとする並行競合を拒否
      if (payload.schedule === undefined && latestItem.schedule_mode === 'none' && payload.hasExecutedAtChange && nextExecutedAt !== null) {
        return {
          status: 'blocked',
          code: 'UNSCHEDULED_PENDING_FORBIDS_EXECUTED_AT',
          i18nKey: '未完了の日時なしTODOに実行日時は設定できません',
          latestItem,
        }
      }

      const pendingCheck = evaluatePendingClearConfirmation(
        latestItem,
        payload.clearExecutedAtConfirmation,
        payload.hasExecutedAtChange ? nextExecutedAt : null,
      )
      if (pendingCheck) return pendingCheck

      nextExecutedAt = null
    }
  }

  const candidate: Record<string, unknown> = {
    ...latestItem,
    title: nextTitle,
    amount: nextAmount,
    type: nextType,
    schedule_mode: nextScheduleMode,
    scheduled_at: nextScheduledAt,
    scheduled_date: nextScheduledDate,
    executed_at: nextExecutedAt,
    notes: nextNotes,
    mealLog: nextScheduleMode === 'none' ? undefined : nextMealLog,
    photos: nextPhotos,
    is_important: nextIsImportant,
  }

  if (nextCategoryId) {
    candidate.categoryId = nextCategoryId
  }
  else {
    delete candidate.categoryId
  }

  return {
    status: 'ready',
    nextItem: validateItemSchedule(candidate),
  }
}

/** ScheduleTransitionPlan の未準備状態を ItemScheduleTransitionError に変換して送出する */
export function assertTransitionReady(plan: ScheduleTransitionPlan): Item {
  if (plan.status === 'ready') return plan.nextItem
  if (plan.status === 'blocked') {
    throw new ItemScheduleTransitionError({
      code: plan.code,
      i18nKey: plan.i18nKey,
      latestItem: plan.latestItem,
    })
  }
  if (plan.status === 'needs_completed_at') {
    throw new ItemScheduleTransitionError({
      code: 'NEEDS_COMPLETED_AT',
      i18nKey: plan.i18nKey,
      latestItem: plan.latestItem,
      suggestedExecutedAt: plan.suggestedExecutedAt,
    })
  }
  throw new ItemScheduleTransitionError({
    code: 'NEEDS_CLEAR_EXECUTED_AT_CONFIRMATION',
    i18nKey: plan.i18nKey,
    latestItem: plan.latestItem,
    existingExecutedAt: plan.existingExecutedAt,
  })
}

/**
 * 日単位の集計日（YYYY-MM-DD）を決定する共通関数（二重集計防止の単一情報源）
 * - none・未完了: null（対象外）
 * - none・完了済み: executed_at の実効日付
 * - date: 指定した暦日（scheduled_date をそのまま使用）
 * - datetime: scheduled_at の実効日付
 */
export function getItemAggregationDate(item: Item, dateChangeLine: number): string | null {
  if (item.schedule_mode === 'datetime') {
    return getEffectiveDateForTime(item.scheduled_at, dateChangeLine)
  }
  if (item.schedule_mode === 'date') {
    return item.scheduled_date
  }
  // schedule_mode === 'none'
  if (item.is_completed && item.executed_at) {
    return getEffectiveDateForTime(item.executed_at, dateChangeLine)
  }
  return null
}

/** 実効的な今日（YYYY-MM-DD）を取得する */
export function getEffectiveToday(dateChangeLine: number, now: Date = new Date()): string {
  return getEffectiveDateForTime(now, dateChangeLine)
}

/** 実効的な明日（YYYY-MM-DD）を取得する */
export function getEffectiveTomorrow(dateChangeLine: number, now: Date = new Date()): string {
  return formatDate(addDays(getEffectiveToday(dateChangeLine, now), 1))
}

/** 「過去の未完了」判定（実効今日より前に予定された未完了 TODO、日時なしは除外） */
export function isOverdueTodo(item: Item, todayEffectiveDate: string, dateChangeLine: number): boolean {
  if (item.type !== 'todo' || item.is_completed || item.schedule_mode === 'none') {
    return false
  }
  const aggDate = getItemAggregationDate(item, dateChangeLine)
  return aggDate !== null && aggDate < todayEffectiveDate
}

/** 日次画面フォーム用: 実効日付と HH:mm から保存用の予定日時を構築（変更線前は翌暦日） */
export function buildScheduledDateTimeForEffectiveDay(
  effectiveDate: string,
  timeStr: string,
  dateChangeLine: number,
): Date {
  const [hours = 0, minutes = 0] = timeStr.split(':').map(Number)
  const date = parseDate(effectiveDate)
  if (hours < dateChangeLine) {
    date.setDate(date.getDate() + 1)
  }
  date.setHours(hours, minutes, 0, 0)
  return date
}

/** 編集モーダル・簡易メニュー用: 明示的な暦日 YYYY-MM-DD と HH:mm から Date を構築 */
export function buildScheduledDateTimeExplicit(calendarDate: string, timeStr: string): Date {
  const [hours = 0, minutes = 0] = timeStr.split(':').map(Number)
  const date = parseDate(calendarDate)
  date.setHours(hours, minutes, 0, 0)
  return date
}

/** 写真アルバムや検索等で使用する安全なソート用タイムスタンプ（Invalid Date / 1970 を生成しない） */
export function getItemSortTimestamp(item: Item): number {
  if (item.schedule_mode === 'datetime') {
    return item.scheduled_at.getTime()
  }
  if (item.schedule_mode === 'date') {
    // 暦日の末尾相当の相対比較キーとしてローカル正午ではなく暦日パース＋created_at で安定化
    return parseDate(item.scheduled_date).getTime()
  }
  if (item.is_completed && item.executed_at) {
    return item.executed_at.getTime()
  }
  return item.created_at.getTime()
}

/** 日次タイムライン（datetime）の安定昇順比較 */
export function compareDailyTimelineItems(a: Item, b: Item): number {
  const aTime = a.schedule_mode === 'datetime' ? a.scheduled_at.getTime() : a.created_at.getTime()
  const bTime = b.schedule_mode === 'datetime' ? b.scheduled_at.getTime() : b.created_at.getTime()
  if (aTime !== bTime) return aTime - bTime
  const createdDiff = a.created_at.getTime() - b.created_at.getTime()
  if (createdDiff !== 0) return createdDiff
  return a.id.localeCompare(b.id)
}

/** 日次「時刻未定のTODO」（date）の安定昇順比較 */
export function compareDateOnlyTodos(a: Item, b: Item): number {
  const createdDiff = a.created_at.getTime() - b.created_at.getTime()
  if (createdDiff !== 0) return createdDiff
  return a.id.localeCompare(b.id)
}

/** 日次「予定なしで完了したTODO」（none 完了済み）の完了時刻昇順比較 */
export function compareCompletedUnscheduledTodos(a: Item, b: Item): number {
  const aExec = a.executed_at ? a.executed_at.getTime() : a.created_at.getTime()
  const bExec = b.executed_at ? b.executed_at.getTime() : b.created_at.getTime()
  if (aExec !== bExec) return aExec - bExec
  const createdDiff = a.created_at.getTime() - b.created_at.getTime()
  if (createdDiff !== 0) return createdDiff
  return a.id.localeCompare(b.id)
}

/** 日次全体（getItemsByDate）の決定論的並び順: 時刻未定 → タイムライン → 予定なし完了 */
export function compareItemsForDailyList(a: Item, b: Item): number {
  const rank = (item: Item) => {
    if (item.schedule_mode === 'date') return 0
    if (item.schedule_mode === 'datetime') return 1
    return 2
  }
  const rankDiff = rank(a) - rank(b)
  if (rankDiff !== 0) return rankDiff
  if (a.schedule_mode === 'date') return compareDateOnlyTodos(a, b)
  if (a.schedule_mode === 'datetime') return compareDailyTimelineItems(a, b)
  return compareCompletedUnscheduledTodos(a, b)
}

/** 横断検索用の決定論的降順ソート（集計日ありを新しい順、日時なし未完了は末尾に作成日時降順） */
export function compareItemsForSearch(a: Item, b: Item, dateChangeLine: number): number {
  const aDate = getItemAggregationDate(a, dateChangeLine)
  const bDate = getItemAggregationDate(b, dateChangeLine)

  if (aDate !== null && bDate !== null) {
    if (aDate !== bDate) return bDate.localeCompare(aDate)
    const aTime = getItemSortTimestamp(a)
    const bTime = getItemSortTimestamp(b)
    if (aTime !== bTime) return bTime - aTime
  }
  else if (aDate !== null || bDate !== null) {
    return aDate !== null ? -1 : 1
  }

  const createdDiff = b.created_at.getTime() - a.created_at.getTime()
  if (createdDiff !== 0) return createdDiff
  return a.id.localeCompare(b.id)
}

/** TODO 専用画面の並び替え比較（日時なしも含め常に安定した決定論的順序） */
export function compareTodosForList(
  a: Item,
  b: Item,
  sortKey: TodoSortKey,
  dateChangeLine: number,
  locale: 'ja' | 'en' = 'ja',
): number {
  const tieBreak = () => {
    const createdDiff = b.created_at.getTime() - a.created_at.getTime()
    if (createdDiff !== 0) return createdDiff
    return a.id.localeCompare(b.id)
  }

  switch (sortKey) {
    case 'created_desc':
      return tieBreak()

    case 'created_asc': {
      const createdDiff = a.created_at.getTime() - b.created_at.getTime()
      return createdDiff !== 0 ? createdDiff : a.id.localeCompare(b.id)
    }

    case 'scheduled_asc': {
      const aHasSchedule = a.schedule_mode !== 'none'
      const bHasSchedule = b.schedule_mode !== 'none'
      if (aHasSchedule !== bHasSchedule) {
        return aHasSchedule ? -1 : 1
      }
      if (aHasSchedule && bHasSchedule) {
        const aDate = getItemAggregationDate(a, dateChangeLine) ?? ''
        const bDate = getItemAggregationDate(b, dateChangeLine) ?? ''
        if (aDate !== bDate) return aDate.localeCompare(bDate)
        // 同日は日次画面と一貫して「日付のみ（時刻未定）」を先、次に「日時指定」を時刻昇順
        if (a.schedule_mode !== b.schedule_mode) {
          return a.schedule_mode === 'date' ? -1 : 1
        }
        if (a.schedule_mode === 'datetime' && b.schedule_mode === 'datetime') {
          const timeDiff = a.scheduled_at.getTime() - b.scheduled_at.getTime()
          if (timeDiff !== 0) return timeDiff
        }
      }
      return tieBreak()
    }

    case 'title_asc': {
      const titleDiff = a.title.localeCompare(b.title, locale)
      return titleDiff !== 0 ? titleDiff : tieBreak()
    }

    case 'important_first': {
      if (a.is_important !== b.is_important) {
        return a.is_important ? -1 : 1
      }
      return tieBreak()
    }
  }
}

/** CSV やテキスト出力等で 3 予定状態を安全に整形（Invalid Date / 1970 年を絶対に返さない） */
export function formatItemScheduleForExport(
  item: Item,
  dateChangeLine: number,
): { mode: ScheduleMode, date: string, time: string, executedAt: string } {
  const executedAt = item.executed_at
    ? `${formatDate(item.executed_at)} ${formatTime(item.executed_at)}`
    : ''

  if (item.schedule_mode === 'datetime') {
    return {
      mode: 'datetime',
      date: getEffectiveDateForTime(item.scheduled_at, dateChangeLine),
      time: formatTime(item.scheduled_at),
      executedAt,
    }
  }
  if (item.schedule_mode === 'date') {
    return {
      mode: 'date',
      date: item.scheduled_date,
      time: '',
      executedAt,
    }
  }
  return {
    mode: 'none',
    date: '',
    time: '',
    executedAt,
  }
}
