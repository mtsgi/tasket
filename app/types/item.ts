/**
 * アイテム種別の型定義
 * - todo: やることリスト
 * - expense: 支出
 * - income: 収入
 */
export type ItemType = 'todo' | 'expense' | 'income'

export interface ExpenseCategory {
  id: string
  name: string
  color: string
  icon: string
  order: number
  defaultName?: string
}

export type ExpenseCategoryChartType = 'doughnut' | 'bar'

/** 実効日付ごとの初回利用履歴 */
export interface DailyActivity {
  date: string
  firstOpenedAt: Date
  dateChangeLine: number
}

/**
 * アイテム・プリセットの予定状態モード
 * - none: 日時なし（予定日・予定時刻なし、TODOのみ）
 * - date: 日付のみ（時刻未定、YYYY-MM-DD を保存、TODOのみ）
 * - datetime: 日付＋時刻（従来の scheduled_at: Date を保存、全種別）
 */
export type ScheduleMode = 'none' | 'date' | 'datetime'

/**
 * アイテム共通フィールド
 */
interface ItemBase {
  id: string // 一意のID（UUID）
  title: string // アイテム名
  amount: number // 金額（TODOの場合は0）
  categoryId?: string // 支出カテゴリのID
  is_completed: boolean // 完了状態
  is_important: boolean // 重要フラグ（TODOで使用）
  executed_at: Date | null // 実行日時（完了時または手動で設定）
  created_at: Date // 作成日時
  notes: string // 備考

  // アルバム機能（写真）
  photos?: string[] // 写真の配列（Base64エンコードされた画像データ）
}

/** 日時なし TODO（食事ログ不可・ダミー日時を持たない） */
export interface UnscheduledTodoItem extends ItemBase {
  type: 'todo'
  schedule_mode: 'none'
  scheduled_at: null
  scheduled_date: null
  mealLog?: undefined
}

/** 日付のみ TODO（時刻未定・YYYY-MM-DD を保存しダミーの00:00を保存しない） */
export interface DateOnlyTodoItem extends ItemBase {
  type: 'todo'
  schedule_mode: 'date'
  scheduled_at: null
  scheduled_date: string // YYYY-MM-DD
  mealLog?: MealLog
}

/** 日時指定 TODO */
export interface DateTimeTodoItem extends ItemBase {
  type: 'todo'
  schedule_mode: 'datetime'
  scheduled_at: Date
  scheduled_date: null
  mealLog?: MealLog
}

export type TodoItem = UnscheduledTodoItem | DateOnlyTodoItem | DateTimeTodoItem

/** 支出アイテム（日時必須） */
export interface ExpenseItem extends ItemBase {
  type: 'expense'
  schedule_mode: 'datetime'
  scheduled_at: Date
  scheduled_date: null
  mealLog?: MealLog
}

/** 収入アイテム（日時必須） */
export interface IncomeItem extends ItemBase {
  type: 'income'
  schedule_mode: 'datetime'
  scheduled_at: Date
  scheduled_date: null
  mealLog?: undefined
}

/**
 * アイテムのデータ構造
 * すべてのタスクと収支を統一的に管理するための判別ユニオン型
 */
export type Item = TodoItem | ExpenseItem | IncomeItem

/** アイテム新規作成時の入力型 */
export type ItemCreateInput = {
  title: string
  amount: number
  type: ItemType
  notes?: string
  categoryId?: string
  mealLog?: MealLog
  photos?: string[]
  is_important?: boolean
  is_completed?: boolean
  executed_at?: Date | null
} & (
  | { schedule_mode?: 'datetime', scheduled_at: Date, scheduled_date?: null }
  | { schedule_mode: 'date', scheduled_date: string, scheduled_at?: null }
  | { schedule_mode: 'none', scheduled_at?: null, scheduled_date?: null }
)

/** アイテム部分更新用の入力型 */
export interface ItemUpdateChanges {
  title?: string
  amount?: number
  type?: ItemType
  categoryId?: string
  is_completed?: boolean
  is_important?: boolean
  schedule_mode?: ScheduleMode
  scheduled_at?: Date | null
  scheduled_date?: string | null
  executed_at?: Date | null
  notes?: string
  mealLog?: MealLog | undefined
  photos?: string[] | undefined
}

/** 未完了 TODO の実績日時クリア確認スナップショット（確認時点の実績日時と完了状態を保持） */
export interface ExecutedAtClearConfirmation {
  /** 確認時点で提示・承認された実績日時のエポックミリ秒 */
  executedAtMs: number
  /** 確認時点の完了状態（未完了のまま変わっていないことを検証） */
  isCompleted: boolean
}

/** 完了済み TODO（executed_at: null）の予定解除に伴う完了日時確定の確認スナップショット */
export interface CompletedAtConfirmation {
  /** 確認開始時点の実績日時エポックミリ秒（null のまま変わっていないことを検証） */
  executedAtMs: number | null
  /** 確認開始時点の完了状態（完了済みのまま変わっていないことを検証） */
  isCompleted: boolean
}

/** TODO カード簡易メニュー等からの予定状態遷移インテント */
export type TodoScheduleIntent
  = | {
    schedule_mode: 'none'
    /** 完了済みかつ既存 executed_at が null の場合に利用者が明示確定した完了日時 */
    completedAt?: Date
    /** 完了日時確定の確認開始時点における状態スナップショット */
    completedAtConfirmation?: CompletedAtConfirmation
    /** 未完了かつ既存 executed_at が非 null の場合に利用者が明示承認した削除確認スナップショット */
    clearExecutedAtConfirmation?: ExecutedAtClearConfirmation
  }
  | {
    schedule_mode: 'date'
    scheduled_date: string
  }
  | {
    schedule_mode: 'datetime'
    scheduled_at: Date
  }

/** 編集モーダルからの予定部分更新パッチ */
export type ItemSchedulePatch
  = | { schedule_mode: 'none' }
    | { schedule_mode: 'date', scheduled_date: string }
    | { schedule_mode: 'datetime', scheduled_at: Date }

/** 編集モーダル保存用の部分更新ペイロード（利用者が明示変更した項目のみを含む） */
export interface ItemEditPayload {
  title?: string
  amount?: number
  type?: ItemType
  /** 予定モード・予定日付・予定日時を明示変更した場合のみ指定 */
  schedule?: ItemSchedulePatch
  categoryId?: string
  hasCategoryChange?: boolean
  /** 実績日時を明示的に編集またはクリアした場合のみ指定（未編集時は省略し元の値・秒・ミリ秒を保持） */
  executed_at?: Date | null
  hasExecutedAtChange?: boolean
  /** 完了済み TODO（executed_at: null）の予定解除に伴う完了日時確定の確認開始時スナップショット */
  completedAtConfirmation?: CompletedAtConfirmation
  /** 未完了 TODO の実績日時を日時なし変更時にクリアする明示確認スナップショット */
  clearExecutedAtConfirmation?: ExecutedAtClearConfirmation
  notes?: string
  /** 食事ログを明示的に追加・編集・削除した場合のみ指定（undefined = 明示削除） */
  mealLog?: MealLog
  hasMealLogChange?: boolean
  /** アルバム写真を明示的に追加・削除した場合のみ指定 */
  photos?: string[]
  hasPhotosChange?: boolean
  is_important?: boolean
}

/**
 * 日ごとのタイトル（その日のメインタスク）
 * 各日に設定できる「今日やること」の見出し
 */
export interface DayTitle {
  id: string // 一意のID（UUID）
  date: string // 対象日（YYYY-MM-DD形式）
  title: string // タイトル
  created_at: Date // 作成日時
}

/**
 * 月ごとの日課（ルーティン）
 * 毎日繰り返し行う習慣やタスクの定義
 */
export interface Routine {
  id: string // 一意のID（UUID）
  yearMonth: string // 対象年月（YYYY-MM形式）
  title: string // 日課のタイトル
  order: number // 表示順序
  created_at: Date // 作成日時
}

/**
 * 日課のステータス
 * - unconfirmed: 未確認（デフォルト）
 * - not_achieved: 未達成（明示的に未完了）
 * - achieved: 達成（完了）
 */
export type RoutineStatus = 'unconfirmed' | 'not_achieved' | 'achieved'

/**
 * 日課の達成記録
 * 特定の日に日課の状態を記録
 */
export interface RoutineLog {
  id: string // 一意のID（UUID）
  routineId: string // 対象の日課ID
  date: string // 達成日（YYYY-MM-DD形式）
  status: RoutineStatus // ステータス（未確認・未達成・達成）
  completed_at: Date | null // 完了日時（達成時のみ）

  // 後方互換性のため保持（マイグレーション時に使用）
  is_completed?: boolean
}

/**
 * 日次サマリーのデータ構造
 * 特定の日の収支とタスク完了状況をまとめたもの
 */
export interface DailySummary {
  date: string // 対象日（YYYY-MM-DD形式）
  income: number // 収入合計
  expense: number // 支出合計
  balance: number // 収支差額（収入 - 支出）
  completedTasks: number // 完了タスク数
  pendingTasks: number // 未完了タスク数
}

/**
 * 月次サマリーのデータ構造
 * 特定の月の収支とタスク完了状況をまとめたもの
 */
export interface MonthlySummary {
  yearMonth: string // 対象年月（YYYY-MM形式）
  income: number // 収入合計
  expense: number // 支出合計
  balance: number // 収支差額（収入 - 支出）
  completedTasks: number // 完了タスク数
  pendingTasks: number // 未完了タスク数
}

/**
 * 年次サマリーのデータ構造
 * 特定の年の収支とタスク完了状況をまとめたもの
 */
export interface YearlySummary {
  year: string // 対象年（YYYY形式）
  income: number // 収入合計
  expense: number // 支出合計
  balance: number // 収支差額（収入 - 支出）
  completedTasks: number // 完了タスク数
  pendingTasks: number // 未完了タスク数
}

/**
 * 支出ランキングアイテムのデータ構造
 * 同じタイトルの支出をグループ化してランキング表示するためのもの
 */
export interface ExpenseRankingItem {
  title: string // 支出項目名
  totalAmount: number // 合計金額
  count: number // 出現回数
}

/** プリセット共通フィールド */
interface PresetBase {
  id: string // 一意のID（UUID）
  title: string // プリセット名（アイテム名）
  categoryId?: string // 支出カテゴリのID
  amount: number // 金額（TODOの場合は0）
  notes: string // 備考
  created_at: Date // 作成日時
}

/** 日時なし TODO プリセット */
export interface UnscheduledTodoPreset extends PresetBase {
  type: 'todo'
  schedule_mode: 'none'
  time: null
}

/** 日付のみ TODO プリセット */
export interface DateOnlyTodoPreset extends PresetBase {
  type: 'todo'
  schedule_mode: 'date'
  time: null
}

/** 時刻指定プリセット（全種別） */
export interface DateTimePreset extends PresetBase {
  type: ItemType
  schedule_mode: 'datetime'
  time: string // 時刻（HH:mm形式）
}

/**
 * プリセットのデータ構造
 * よく使うタスク設定を保存し、簡単に再利用できるようにする
 */
export type Preset = UnscheduledTodoPreset | DateOnlyTodoPreset | DateTimePreset

/** プリセット新規作成用の入力型 */
export type PresetCreateInput = {
  title: string
  type: ItemType
  amount?: number
  notes?: string
  categoryId?: string
} & (
  | { schedule_mode?: 'datetime', time: string }
  | { schedule_mode: 'date', time?: null }
  | { schedule_mode: 'none', time?: null }
)

/** プリセット部分更新用の入力型 */
export interface PresetUpdateChanges {
  title?: string
  schedule_mode?: ScheduleMode
  time?: string | null
  type?: ItemType
  categoryId?: string
  amount?: number
  notes?: string
}

/**
 * 食事ログのデータ構造
 * TODOアイテムに紐づけて食事内容を記録
 */
export interface MealLog {
  calories?: number // カロリー（kcal）
  protein?: number // タンパク質（g）
  carbs?: number // 炭水化物（g）
  fat?: number // 脂質（g）
  photo?: string // 写真（Base64エンコードされた画像データ）
  memo?: string // 自由メモ
}

/**
 * 睡眠セッションのデータ由来種別
 * - tasket: Tasketで作成またはHealth ConnectへTasketが書き込んだセッション
 * - external: 他アプリがHealth Connectへ書き込んだ未編集セッション
 * - manual: 他アプリ由来のセッションをTasket上でローカル編集したセッション
 */
export type SleepSessionSource = 'tasket' | 'external' | 'manual'

/**
 * 睡眠セッションのデータ構造
 * 1日の中の各睡眠時間帯（夜間睡眠や昼寝などの分割睡眠）を記録
 */
export interface SleepSession {
  startTime: string // 開始日時（ISO 8601形式）または時刻（HH:mm形式）
  endTime: string // 終了日時（ISO 8601形式）または時刻（HH:mm形式）
  id?: string // Health Connect上のレコードID（オプション）
  clientRecordId?: string // Tasketが付与したclientRecordId（オプション）
  clientRecordVersion?: number // Tasketが付与したclientRecordVersion（オプション）
  dataOrigin?: string // 作成元パッケージ名（オプション）
  source?: SleepSessionSource // セッションの由来（オプション）
  originalStartTime?: string // フォーム表示前の元ISO開始日時（秒以下の精度保持用・オプション）
  originalEndTime?: string // フォーム表示前の元ISO終了日時（秒以下の精度保持用・オプション）
}

/**
 * Health Connectにおける項目別の数値マップ（由来別集計用）
 */
export interface HealthConnectMetricValueMap {
  steps?: number
  waterIntake?: number
  exerciseMinutes?: number
  heartRate?: number
  weight?: number
  bodyFatPercentage?: number
}

/**
 * Health Connectとの同期状態メタデータ
 * 手動入力値の上書き防止および未変更データの二重書き込み（循環同期）防止に使用
 */
export interface HealthConnectSyncMetadata {
  steps?: number
  sleepHours?: number
  sleepSessions?: SleepSession[]
  heartRate?: number
  weight?: number
  bodyFatPercentage?: number
  waterIntake?: number
  exerciseMinutes?: number
  /** 他アプリ（DataOrigin != Tasket）由来の集計・測定値 */
  externalValues?: HealthConnectMetricValueMap
  /** Tasket自身（DataOrigin == Tasket）がHealth Connectへ書き込んだ値 */
  tasketValues?: HealthConnectMetricValueMap
  /** 他アプリ由来の心拍数サンプルが存在するか */
  hasExternalHeartRate?: boolean
  /** 項目ごとの最終書き込み clientRecordVersion */
  clientRecordVersions?: Partial<Record<'steps' | 'sleep' | 'heartRate' | 'weight' | 'bodyFatPercentage' | 'waterIntake' | 'exerciseMinutes', number>>
  /** TasketがHealth Connect上に作成済みの睡眠セッションclientRecordId一覧（削除漏れ・再試行管理用） */
  tasketSleepClientRecordIds?: string[]
  /** 削除失敗により次回再試行が必要な睡眠セッションclientRecordId一覧 */
  pendingDeleteSleepClientRecordIds?: string[]
  syncedAt?: string
}

/**
 * Health Connect連携設定
 */
export interface HealthConnectSettings {
  enabled: boolean // Health Connect連携の有効/無効
  lastSyncedAt?: string | null // 最終同期日時（ISO 8601形式）
}

/**
 * 健康データのデータ構造
 * 日ごとの健康状態を記録
 */
export interface HealthData {
  id: string // 一意のID（UUID）
  date: string // 記録日（YYYY-MM-DD形式）

  // 基本測定値
  weight?: number // 体重（kg）
  bodyFatPercentage?: number // 体脂肪率（%）
  muscleMass?: number // 筋肉量（kg）
  visceralFatLevel?: number // 内臓脂肪レベル
  basalMetabolicRate?: number // 基礎代謝量（kcal）
  bodyWaterPercentage?: number // 体内水分率（%）
  boneMass?: number // 骨塩量（kg）
  proteinPercentage?: number // タンパク質（%）

  // 循環器系
  systolicBloodPressure?: number // 最高血圧（mmHg）
  diastolicBloodPressure?: number // 最低血圧（mmHg）
  heartRate?: number // 脈拍/心拍数（bpm）

  // その他のバイタル
  bodyTemperature?: number // 体温（℃）
  spo2?: number // 血中酸素濃度（%）

  // 活動量
  sleepHours?: number // 睡眠時間（時間）
  sleepSessions?: SleepSession[] // 睡眠セッション一覧（開始・終了時刻）
  steps?: number // 歩数
  exerciseMinutes?: number // 運動時間（分）
  caloriesBurned?: number // 消費カロリー（kcal）
  waterIntake?: number // 水分摂取量（ml）

  // 女性向け
  menstrualCycle?: 'menstruation' | 'follicular' | 'ovulation' | 'luteal' | null // 生理周期

  // その他
  medicationRecord?: string // 服薬記録
  healthMemo?: string // 体調に関する自由記録メモ

  // Health Connect同期メタデータ（オプション、既存データ・バックアップ互換）
  healthConnectSync?: HealthConnectSyncMetadata

  created_at: Date // 作成日時
  updated_at: Date // 更新日時
}

/**
 * 月次健康サマリーのデータ構造
 * 特定の月の健康データをまとめたもの
 */
export interface MonthlyHealthSummary {
  yearMonth: string // 対象年月（YYYY-MM形式）

  // 平均値
  avgWeight?: number // 平均体重
  avgBodyFatPercentage?: number // 平均体脂肪率
  avgMuscleMass?: number // 平均筋肉量
  avgVisceralFatLevel?: number // 平均内臓脂肪レベル
  avgSystolicBloodPressure?: number // 平均最高血圧
  avgDiastolicBloodPressure?: number // 平均最低血圧
  avgHeartRate?: number // 平均心拍数
  avgSleepHours?: number // 平均睡眠時間
  avgBodyWaterPercentage?: number // 平均体内水分率
  avgBoneMass?: number // 平均骨塩量
  avgProteinPercentage?: number // 平均タンパク質

  // 合計値
  totalSteps?: number // 合計歩数
  totalExerciseMinutes?: number // 合計運動時間
  totalCaloriesIntake?: number // 合計摂取カロリー
  totalCaloriesBurned?: number // 合計消費カロリー

  // 先月との比較
  weightChange?: number // 体重変化（kg）
  bodyFatChange?: number // 体脂肪率変化（%）
  muscleMassChange?: number // 筋肉量変化（kg）
  visceralFatLevelChange?: number // 内臓脂肪レベル変化
  heartRateChange?: number // 心拍数変化（bpm）
  sleepHoursChange?: number // 睡眠時間変化（時間）
  stepsChange?: number // 歩数変化

  recordCount: number // 記録日数
}

/**
 * 収支推移グラフの表示設定
 */
export interface ExpenseChartSettings {
  dataMode: 'daily' | 'cumulative' // データモード（単日/累積）
  chartType: 'line' | 'bar' // グラフの種類（折れ線/棒グラフ）
  visibleDatasets: {
    income: boolean // 収入の表示/非表示
    expense: boolean // 支出の表示/非表示
    balance: boolean // 残高の表示/非表示
  }
}

/**
 * アプリ設定のデータ構造
 * チュートリアル状態、ロック設定、表示設定などのアプリケーション設定を保存
 */
export interface AppSettings {
  id: string // 設定ID（固定値 'app-settings' を使用）

  // チュートリアル関連
  hasSeenTutorial: boolean // チュートリアルを見たことがあるか

  // ロック設定関連
  lockEnabled: boolean // ロック機能の有効/無効
  pinHash: string | null // PINコードのハッシュ値
  biometricEnabled: boolean // 生体認証の有効/無効
  biometricCredentialId: string | null // 生体認証のクレデンシャルID
  maxAttempts: number // 最大試行回数
  lockTimeout: number // ロック解除後の再ロックタイムアウト（ミリ秒）

  // 表示設定関連
  darkMode: boolean // ダークモードの有効/無効
  darkModeSync: boolean // システム(OS)のダークモード設定と同期するかどうか
  backgroundImage: string | File // 背景画像（パスまたはFileオブジェクト）
  dateChangeLine: number // 日付変更線の時刻（0-23時）
  language: 'ja' | 'en' // 表示言語
  calendarDisplay: {
    showExpense: boolean // 支出合計の表示/非表示
    showIncome: boolean // 収入合計の表示/非表示
    showMainTask: boolean // その日のメインタスクの表示/非表示
    showTaskCount: boolean // タスクの合計数の表示/非表示
  }

  // 健康管理設定
  height?: number // 身長（cm）- BMI計算に使用
  healthGraphSettings?: {
    spanGaps?: boolean // データの欠けた日を補完する（線をつなげる）
    chartHeight?: 'small' | 'medium' | 'large' // グラフの高さ
    showGridLines?: boolean // グリッド線の表示/非表示
    lineTension?: 'straight' | 'smooth' // 折れ線の形状（直線/なめらか）
    pointRadius?: 'small' | 'medium' | 'large' // データポイントのサイズ
    fillArea?: boolean // グラフエリアの塗りつぶし
  }
  healthConnectSettings?: HealthConnectSettings

  // 収支推移グラフ設定
  expenseChartSettings?: ExpenseChartSettings
  expenseCategoryChartType?: ExpenseCategoryChartType

  // デイリーチェックイン設定
  dailyCheckInModalEnabled?: boolean // 初回利用時のチェックインモーダル自動表示（デフォルト: true）

  updated_at: Date // 更新日時
}
