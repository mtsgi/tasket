/**
 * テスト用ファクトリ関数
 * テストデータの生成に使用するヘルパー
 */
import type {
  Item,
  ItemType,
  ScheduleMode,
  UnscheduledTodoItem,
  DateOnlyTodoItem,
  DateTimeTodoItem,
  ExpenseItem,
  IncomeItem,
  HealthData,
  Preset,
  UnscheduledTodoPreset,
  DateOnlyTodoPreset,
  DateTimePreset,
  Routine,
  RoutineLog,
  RoutineStatus,
  DayTitle,
  MealLog,
} from '../../app/types/item'

let counter = 0

/** テスト用にユニークなIDを生成 */
function generateId(): string {
  counter++
  return `test-id-${counter}`
}

/** カウンターをリセット（テスト間で呼び出す） */
export function resetIdCounter(): void {
  counter = 0
}

type FlatItemOverrides = {
  id?: string
  title?: string
  amount?: number
  type?: ItemType
  is_completed?: boolean
  is_important?: boolean
  schedule_mode?: ScheduleMode
  scheduled_at?: Date | null
  scheduled_date?: string | null
  executed_at?: Date | null
  created_at?: Date
  notes?: string
  mealLog?: MealLog
  categoryId?: string
}

/** テスト用Itemを生成（既定は日時指定TODO） */
export function createItem(overrides: FlatItemOverrides = {}): Item {
  const type = overrides.type ?? 'todo'
  const scheduleMode = overrides.schedule_mode ?? 'datetime'
  const base = {
    id: overrides.id ?? generateId(),
    title: overrides.title ?? 'テストアイテム',
    amount: overrides.amount ?? 0,
    is_completed: overrides.is_completed ?? false,
    is_important: overrides.is_important ?? false,
    executed_at: overrides.executed_at ?? null,
    created_at: overrides.created_at ?? new Date('2025-12-01T00:00:00'),
    notes: overrides.notes ?? '',
    ...(overrides.categoryId !== undefined ? { categoryId: overrides.categoryId } : {}),
  }

  if (type === 'expense') {
    return {
      ...base,
      type: 'expense',
      schedule_mode: 'datetime',
      scheduled_at: overrides.scheduled_at ?? new Date('2025-12-15T10:00:00'),
      scheduled_date: null,
    }
  }
  if (type === 'income') {
    return {
      ...base,
      type: 'income',
      schedule_mode: 'datetime',
      scheduled_at: overrides.scheduled_at ?? new Date('2025-12-15T10:00:00'),
      scheduled_date: null,
    }
  }
  if (scheduleMode === 'none') {
    return {
      ...base,
      type: 'todo',
      schedule_mode: 'none',
      scheduled_at: null,
      scheduled_date: null,
    }
  }
  const todoBase = {
    ...base,
    ...(overrides.mealLog !== undefined ? { mealLog: overrides.mealLog } : {}),
  }
  if (scheduleMode === 'date') {
    return {
      ...todoBase,
      type: 'todo',
      schedule_mode: 'date',
      scheduled_at: null,
      scheduled_date: overrides.scheduled_date ?? '2025-12-15',
    }
  }
  return {
    ...todoBase,
    type: 'todo',
    schedule_mode: 'datetime',
    scheduled_at: overrides.scheduled_at ?? new Date('2025-12-15T10:00:00'),
    scheduled_date: null,
  }
}

/** テスト用の日時なしTODOを生成 */
export function createUnscheduledTodo(
  overrides: Partial<Omit<UnscheduledTodoItem, 'type' | 'schedule_mode' | 'scheduled_at' | 'scheduled_date'>> = {},
): UnscheduledTodoItem {
  return {
    id: generateId(),
    title: '日時なしTODO',
    amount: 0,
    type: 'todo',
    is_completed: false,
    is_important: false,
    schedule_mode: 'none',
    scheduled_at: null,
    scheduled_date: null,
    executed_at: null,
    created_at: new Date('2025-12-01T00:00:00'),
    notes: '',
    ...overrides,
  }
}

/** テスト用の日付のみTODOを生成 */
export function createDateOnlyTodo(
  overrides: Partial<Omit<DateOnlyTodoItem, 'type' | 'schedule_mode' | 'scheduled_at'>> = {},
): DateOnlyTodoItem {
  return {
    id: generateId(),
    title: '日付のみTODO',
    amount: 0,
    type: 'todo',
    is_completed: false,
    is_important: false,
    schedule_mode: 'date',
    scheduled_at: null,
    scheduled_date: '2025-12-15',
    executed_at: null,
    created_at: new Date('2025-12-01T00:00:00'),
    notes: '',
    ...overrides,
  }
}

/** テスト用の日時指定TODOを生成 */
export function createDateTimeTodo(
  overrides: Partial<Omit<DateTimeTodoItem, 'type' | 'schedule_mode' | 'scheduled_date'>> = {},
): DateTimeTodoItem {
  return {
    id: generateId(),
    title: '日時指定TODO',
    amount: 0,
    type: 'todo',
    is_completed: false,
    is_important: false,
    schedule_mode: 'datetime',
    scheduled_at: new Date('2025-12-15T10:00:00'),
    scheduled_date: null,
    executed_at: null,
    created_at: new Date('2025-12-01T00:00:00'),
    notes: '',
    ...overrides,
  }
}

/** テスト用の支出Itemを生成 */
export function createExpenseItem(
  overrides: Partial<Omit<ExpenseItem, 'type' | 'schedule_mode' | 'scheduled_date'>> = {},
): ExpenseItem {
  return createItem({
    type: 'expense',
    amount: 1000,
    title: '支出テスト',
    ...overrides,
  }) as ExpenseItem
}

/** テスト用の収入Itemを生成 */
export function createIncomeItem(
  overrides: Partial<Omit<IncomeItem, 'type' | 'schedule_mode' | 'scheduled_date'>> = {},
): IncomeItem {
  return createItem({
    type: 'income',
    amount: 5000,
    title: '収入テスト',
    ...overrides,
  }) as IncomeItem
}

/** テスト用の食事ログ付きItemを生成 */
export function createMealItem(
  overrides: FlatItemOverrides = {},
  mealOverrides: Partial<MealLog> = {},
): Item {
  return createItem({
    type: 'todo',
    title: '食事テスト',
    mealLog: {
      calories: 500,
      protein: 20,
      carbs: 60,
      fat: 15,
      memo: '',
      ...mealOverrides,
    },
    ...overrides,
  })
}

/** テスト用HealthDataを生成 */
export function createHealthData(overrides: Partial<HealthData> = {}): HealthData {
  return {
    id: generateId(),
    date: '2025-12-15',
    weight: 70,
    bodyFatPercentage: 20,
    created_at: new Date('2025-12-15T00:00:00'),
    updated_at: new Date('2025-12-15T00:00:00'),
    ...overrides,
  }
}

type FlatPresetOverrides = {
  id?: string
  title?: string
  schedule_mode?: ScheduleMode
  time?: string | null
  type?: ItemType
  amount?: number
  notes?: string
  created_at?: Date
  categoryId?: string
}

/** テスト用Presetを生成（既定は日時指定プリセット） */
export function createPreset(overrides: FlatPresetOverrides = {}): Preset {
  const type = overrides.type ?? 'todo'
  const scheduleMode = type === 'todo' ? (overrides.schedule_mode ?? 'datetime') : 'datetime'
  const base = {
    id: overrides.id ?? generateId(),
    title: overrides.title ?? 'テストプリセット',
    amount: overrides.amount ?? 0,
    notes: overrides.notes ?? '',
    created_at: overrides.created_at ?? new Date('2025-12-01T00:00:00'),
    ...(overrides.categoryId !== undefined ? { categoryId: overrides.categoryId } : {}),
  }

  if (type === 'todo' && scheduleMode === 'none') {
    return {
      ...base,
      type: 'todo',
      schedule_mode: 'none',
      time: null,
    }
  }
  if (type === 'todo' && scheduleMode === 'date') {
    return {
      ...base,
      type: 'todo',
      schedule_mode: 'date',
      time: null,
    }
  }
  return {
    ...base,
    type,
    schedule_mode: 'datetime',
    time: overrides.time ?? '09:00',
  } as DateTimePreset
}

/** テスト用の日時なしTODOプリセットを生成 */
export function createUnscheduledPreset(
  overrides: Partial<Omit<UnscheduledTodoPreset, 'type' | 'schedule_mode' | 'time'>> = {},
): UnscheduledTodoPreset {
  return {
    id: generateId(),
    title: '日時なしプリセット',
    type: 'todo',
    schedule_mode: 'none',
    time: null,
    amount: 0,
    notes: '',
    created_at: new Date('2025-12-01T00:00:00'),
    ...overrides,
  }
}

/** テスト用の日付のみTODOプリセットを生成 */
export function createDateOnlyPreset(
  overrides: Partial<Omit<DateOnlyTodoPreset, 'type' | 'schedule_mode' | 'time'>> = {},
): DateOnlyTodoPreset {
  return {
    id: generateId(),
    title: '日付のみプリセット',
    type: 'todo',
    schedule_mode: 'date',
    time: null,
    amount: 0,
    notes: '',
    created_at: new Date('2025-12-01T00:00:00'),
    ...overrides,
  }
}

/** テスト用Routineを生成 */
export function createRoutine(overrides: Partial<Routine> = {}): Routine {
  return {
    id: generateId(),
    title: 'テスト日課',
    yearMonth: '2025-12',
    order: 0,
    created_at: new Date('2025-12-01T00:00:00'),
    ...overrides,
  }
}

/** テスト用RoutineLogを生成 */
export function createRoutineLog(overrides: Partial<RoutineLog> = {}): RoutineLog {
  return {
    id: generateId(),
    routineId: 'routine-1',
    date: '2025-12-15',
    status: 'unconfirmed' as RoutineStatus,
    completed_at: null,
    ...overrides,
  }
}

/** テスト用DayTitleを生成 */
export function createDayTitle(overrides: Partial<DayTitle> = {}): DayTitle {
  return {
    id: generateId(),
    date: '2025-12-15',
    title: 'テストタイトル',
    created_at: new Date('2025-12-01T00:00:00'),
    ...overrides,
  }
}
