import dayjs from 'dayjs'
import type { DailyActivity, HealthData, Item, RoutineLog } from '~/types/item'
import { getItemAggregationDate } from '~/utils/itemSchedule'
import { calculateTotalSleepHours } from '~/utils/sleepSessions'

export const STREAK_MILESTONES = [7, 14, 30, 100, 180, 365] as const

export type StreakCategoryId
  = | 'usage'
    | 'overall'
    | 'health'
    | 'routine'
    | 'todo'
    | 'expense'
    | 'meal'
    | 'weight'
    | 'sleep'
    | 'bloodPressure'
    | 'steps'

export interface StreakCategoryMeta {
  id: StreakCategoryId
  label: string
  icon: string
  color: string
  group: 'primary' | 'detail'
  quickFilter: boolean
}

/** 連続記録・スタンプ帳で共通利用するカテゴリ定義 */
export const STREAK_CATEGORIES: readonly StreakCategoryMeta[] = [
  { id: 'usage', label: 'Tasket利用', icon: 'mdi:fire', color: '#4a90d9', group: 'primary', quickFilter: true },
  { id: 'overall', label: '総合記録', icon: 'mdi:notebook-edit-outline', color: '#3f72af', group: 'primary', quickFilter: true },
  { id: 'health', label: '健康データ', icon: 'mdi:heart-pulse', color: '#e91e63', group: 'primary', quickFilter: true },
  { id: 'routine', label: '日課達成', icon: 'mdi:check-circle-outline', color: '#4caf50', group: 'primary', quickFilter: true },
  { id: 'todo', label: 'TODO記録', icon: 'mdi:clipboard-check-outline', color: '#2196f3', group: 'detail', quickFilter: true },
  { id: 'expense', label: '収支記録', icon: 'mdi:cash-multiple', color: '#ff9800', group: 'detail', quickFilter: true },
  { id: 'meal', label: '食事記録', icon: 'mdi:food', color: '#8bc34a', group: 'detail', quickFilter: true },
  { id: 'weight', label: '体重記録', icon: 'mdi:scale-bathroom', color: '#607d8b', group: 'detail', quickFilter: false },
  { id: 'sleep', label: '睡眠記録', icon: 'mdi:sleep', color: '#5c6bc0', group: 'detail', quickFilter: false },
  { id: 'bloodPressure', label: '血圧記録', icon: 'mdi:heart', color: '#f44336', group: 'detail', quickFilter: false },
  { id: 'steps', label: '歩数記録', icon: 'mdi:walk', color: '#009688', group: 'detail', quickFilter: false },
] as const

export interface StreakSummary {
  current: number
  longest: number
  monthCount: number
  totalCount: number
  recordedToday: boolean
  recentDays: { date: string, recorded: boolean }[]
}

export interface MilestoneProgress {
  /** 当日ちょうど達成したマイルストーン（該当なしは null） */
  reached: number | null
  /** 次に目指すマイルストーン日数（365日以降は365日単位） */
  nextTarget: number
  /** 次のマイルストーンまでの残り日数 */
  daysRemaining: number
  /** 次のマイルストーンに対する進捗率（0〜99%、到達済み目標のみ100%） */
  progressPercent: number
  /** 過去最長記録までに達成済みのマイルストーン一覧 */
  achievedList: number[]
}

export type CheckInTone = 'idle' | 'first' | 'restarted' | 'continuing'

export interface CheckInStatus {
  summary: StreakSummary
  tone: CheckInTone
  /** 前日までの過去最長を上回っているか */
  isNewRecord: boolean
  /** 過去の別ストリークの最長記録を今日ちょうど突破したか */
  surpassedPastStreak: boolean
  /** 節目達成または過去ストリーク突破による特別演出対象か */
  hasSpecialCelebration: boolean
  milestone: MilestoneProgress
}

export type StampDayState = 'stamped' | 'missed' | 'today-stamped' | 'today-pending' | 'future'

export interface StampCalendarCell {
  date: string | null
  day: number | null
  dayOfWeek: number
  state: StampDayState | 'empty'
  isToday: boolean
  isFuture: boolean
  isRecorded: boolean
  firstOpenedAt?: Date
}

export interface StampCalendarMonth {
  yearMonth: string
  daysInMonth: number
  recordedDays: number
  elapsedDays: number
  completionRate: number
  cells: StampCalendarCell[]
}

export function isActivityDate(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && dayjs(date).format('YYYY-MM-DD') === date
}

/** 連続する日付区間（ラン）の長さを時系列順に抽出する */
function extractStreakRuns(sortedDates: string[]): number[] {
  const runs: number[] = []
  let run = 0
  let previous = ''
  for (const date of sortedDates) {
    if (previous && dayjs(previous).add(1, 'day').format('YYYY-MM-DD') === date) {
      run += 1
    }
    else {
      if (run > 0) runs.push(run)
      run = 1
    }
    previous = date
  }
  if (run > 0) runs.push(run)
  return runs
}

/** 今日が未記録でも昨日までの連続は維持。未来日・重複日は集計しない。 */
export function calculateStreak(dates: Iterable<string>, today: string, month = today.slice(0, 7)): StreakSummary {
  const days = new Set([...dates].filter(date => isActivityDate(date) && date <= today))
  const sorted = [...days].sort()
  const runs = extractStreakRuns(sorted)
  const longest = runs.length > 0 ? Math.max(...runs) : 0
  let cursor = days.has(today) ? today : dayjs(today).subtract(1, 'day').format('YYYY-MM-DD')
  let current = 0
  while (days.has(cursor)) {
    current++
    cursor = dayjs(cursor).subtract(1, 'day').format('YYYY-MM-DD')
  }
  return {
    current,
    longest,
    monthCount: sorted.filter(date => date.startsWith(month + '-')).length,
    totalCount: sorted.length,
    recordedToday: days.has(today),
    recentDays: Array.from({ length: 7 }, (_, index) => {
      const date = dayjs(today).subtract(6 - index, 'day').format('YYYY-MM-DD')
      return { date, recorded: days.has(date) }
    }),
  }
}

/** 指定日数がマイルストーン達成日かどうかを判定する（365日以降は365日単位） */
export function isMilestoneDay(days: number, milestones: readonly number[] = STREAK_MILESTONES): boolean {
  if (days <= 0) return false
  return milestones.includes(days) || (days > 365 && days % 365 === 0)
}

/** 現在の連続日数・最長記録から次マイルストーンと達成済み一覧を算出する */
export function getMilestoneProgress(
  current: number,
  longest: number,
  recordedToday: boolean,
  milestones: readonly number[] = STREAK_MILESTONES,
): MilestoneProgress {
  const safeCurrent = Math.max(0, current)
  const safeLongest = Math.max(0, longest)
  const reached = recordedToday && isMilestoneDay(safeCurrent, milestones) ? safeCurrent : null

  const nextStandard = milestones.find(target => target > safeCurrent)
  const nextTarget = nextStandard ?? (Math.floor(safeCurrent / 365) + 1) * 365
  const daysRemaining = Math.max(0, nextTarget - safeCurrent)
  const rawPercent = nextTarget > 0 ? Math.round((safeCurrent / nextTarget) * 100) : 0
  const progressPercent = safeCurrent >= nextTarget ? 100 : Math.max(0, Math.min(99, rawPercent))

  const achievedList: number[] = milestones.filter(target => target <= safeLongest)
  for (let yearly = 730; yearly <= safeLongest; yearly += 365) {
    if (!achievedList.includes(yearly)) {
      achievedList.push(yearly)
    }
  }

  return {
    reached,
    nextTarget,
    daysRemaining,
    progressPercent,
    achievedList,
  }
}

/** 利用履歴から当日のチェックイン状態・最長更新・特別演出要否を決定的に算出する */
export function evaluateCheckInStatus(
  dates: Iterable<string>,
  today: string,
  milestones: readonly number[] = STREAK_MILESTONES,
): CheckInStatus {
  const days = new Set([...dates].filter(date => isActivityDate(date) && date <= today))
  const sorted = [...days].sort()
  const runs = extractStreakRuns(sorted)
  const summary = calculateStreak(sorted, today)

  let tone: CheckInTone = 'idle'
  if (summary.recordedToday) {
    if (summary.current === 1 && summary.totalCount === 1) {
      tone = 'first'
    }
    else if (summary.current === 1 && summary.totalCount > 1) {
      tone = 'restarted'
    }
    else {
      tone = 'continuing'
    }
  }

  // 過去の別ストリーク（今日を含む現在の連続区間より前のすべての区間）の最長を求める
  const priorStreakBest = summary.recordedToday && runs.length > 1
    ? Math.max(...runs.slice(0, -1))
    : 0
  const previousLongest = summary.recordedToday
    ? Math.max(priorStreakBest, summary.current - 1)
    : summary.longest

  const isNewRecord = summary.recordedToday && previousLongest > 0 && summary.current > previousLongest
  const surpassedPastStreak = summary.recordedToday && priorStreakBest > 0 && summary.current === priorStreakBest + 1
  const milestone = getMilestoneProgress(summary.current, summary.longest, summary.recordedToday, milestones)
  const hasSpecialCelebration = summary.recordedToday && (milestone.reached !== null || surpassedPastStreak)

  return {
    summary,
    tone,
    isNewRecord,
    surpassedPastStreak,
    hasSpecialCelebration,
    milestone,
  }
}

/** 対象年月のスタンプ帳カレンダー用グリッドデータを生成する（未来日はスタンプ対象外） */
export function buildStampCalendarMonth(
  dates: Iterable<string>,
  yearMonth: string,
  today: string,
  activitiesByDate?: ReadonlyMap<string, DailyActivity>,
): StampCalendarMonth {
  const validYearMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(yearMonth)
  const firstDate = validYearMonth ? dayjs(`${yearMonth}-01`) : null
  const daysInMonth = firstDate && firstDate.isValid() ? firstDate.daysInMonth() : 0
  const firstWeekday = firstDate && firstDate.isValid() ? firstDate.day() : 0
  const recordedSet = new Set([...dates].filter(date => isActivityDate(date) && date <= today))

  const cells: StampCalendarCell[] = []

  // 月初の曜日までの空白セル
  for (let i = 0; i < firstWeekday; i++) {
    cells.push({
      date: null,
      day: null,
      dayOfWeek: i,
      state: 'empty',
      isToday: false,
      isFuture: false,
      isRecorded: false,
    })
  }

  let recordedDays = 0
  for (let day = 1; day <= daysInMonth; day++) {
    const date = `${yearMonth}-${String(day).padStart(2, '0')}`
    const dayOfWeek = (firstWeekday + day - 1) % 7
    const isToday = date === today
    const isFuture = date > today
    const isRecorded = !isFuture && recordedSet.has(date)
    if (isRecorded) recordedDays += 1

    let state: StampDayState
    if (isFuture) {
      state = 'future'
    }
    else if (isToday) {
      state = isRecorded ? 'today-stamped' : 'today-pending'
    }
    else {
      state = isRecorded ? 'stamped' : 'missed'
    }

    cells.push({
      date,
      day,
      dayOfWeek,
      state,
      isToday,
      isFuture,
      isRecorded,
      firstOpenedAt: isRecorded ? activitiesByDate?.get(date)?.firstOpenedAt : undefined,
    })
  }

  // 最終週を7列に揃える空白セル
  while (cells.length % 7 !== 0) {
    cells.push({
      date: null,
      day: null,
      dayOfWeek: cells.length % 7,
      state: 'empty',
      isToday: false,
      isFuture: false,
      isRecorded: false,
    })
  }

  const todayMonth = today.slice(0, 7)
  let elapsedDays = 0
  if (yearMonth < todayMonth) {
    elapsedDays = daysInMonth
  }
  else if (yearMonth === todayMonth) {
    elapsedDays = Math.min(daysInMonth, Number.parseInt(today.slice(8, 10), 10) || 0)
  }

  const completionRate = daysInMonth > 0 ? Math.round((recordedDays / daysInMonth) * 100) : 0

  return {
    yearMonth,
    daysInMonth,
    recordedDays,
    elapsedDays,
    completionRate,
    cells,
  }
}

const healthFields = [
  'weight', 'bodyFatPercentage', 'muscleMass', 'visceralFatLevel', 'basalMetabolicRate',
  'bodyWaterPercentage', 'boneMass', 'proteinPercentage', 'systolicBloodPressure',
  'diastolicBloodPressure', 'heartRate', 'bodyTemperature', 'spo2', 'sleepHours',
  'steps', 'exerciseMinutes', 'caloriesBurned', 'waterIntake',
  'menstrualCycle', 'medicationRecord', 'healthMemo',
] as const

function hasValue(value: unknown): boolean {
  return typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string' && value.trim().length > 0
}

function hasSleepValue(data: HealthData): boolean {
  if (hasValue(data.sleepHours)) {
    return true
  }
  return hasValue(calculateTotalSleepHours(data.sleepSessions, data.date))
}

export function hasHealthRecord(data: HealthData): boolean {
  return healthFields.some(field => hasValue(data[field])) || hasSleepValue(data)
}

/** 記録ストリークは対象日で集計し、利用履歴から独立させる。 */
export function collectRecordDates(health: HealthData[], logs: RoutineLog[], items: Item[], dateChangeLine: number) {
  const dates = {
    health: health.filter(hasHealthRecord).map(data => data.date),
    weight: health.filter(data => hasValue(data.weight)).map(data => data.date),
    sleep: health.filter(hasSleepValue).map(data => data.date),
    bloodPressure: health.filter(data => hasValue(data.systolicBloodPressure) || hasValue(data.diastolicBloodPressure)).map(data => data.date),
    steps: health.filter(data => hasValue(data.steps)).map(data => data.date),
    routine: logs.filter(log => log.status === 'achieved').map(log => log.date),
    todo: [] as string[],
    expense: [] as string[],
    meal: [] as string[],
  }
  for (const item of items) {
    const date = getItemAggregationDate(item, dateChangeLine)
    if (!date) continue
    if (item.type === 'todo') dates.todo.push(date)
    if (item.type === 'expense' || item.type === 'income') dates.expense.push(date)
    if (item.mealLog && Object.values(item.mealLog).some(hasValue)) dates.meal.push(date)
  }
  return { ...dates, overall: [...dates.health, ...dates.routine, ...dates.todo, ...dates.expense, ...dates.meal] }
}

export const DAILY_ACTIVITY_PARSE_ERROR_KEY = '利用履歴の形式が無効です'

export class DailyActivityParseError extends Error {
  readonly i18nKey: string

  constructor(i18nKey = DAILY_ACTIVITY_PARSE_ERROR_KEY) {
    super(i18nKey)
    this.name = 'DailyActivityParseError'
    this.i18nKey = i18nKey
  }
}

/** バックアップからの履歴も同じ検証を通す。 */
export function parseDailyActivities(value: unknown): DailyActivity[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new DailyActivityParseError()
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object' || typeof entry.date !== 'string'
      || !isActivityDate(entry.date) || typeof entry.firstOpenedAt !== 'string'
      || !Number.isFinite(new Date(entry.firstOpenedAt).getTime())
      || !Number.isInteger(entry.dateChangeLine) || entry.dateChangeLine < 0 || entry.dateChangeLine > 23) {
      throw new DailyActivityParseError()
    }
    return { date: entry.date, firstOpenedAt: new Date(entry.firstOpenedAt), dateChangeLine: entry.dateChangeLine }
  })
}
