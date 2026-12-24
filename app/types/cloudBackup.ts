/**
 * クラウドバックアップ機能の型定義
 * クラウドストレージへのデータバックアップ・復元を管理
 */

import type { ExpenseCategory, HealthData, ItemType, MealLog, Routine, RoutineLog, DayTitle, AppSettings, DailyActivity, ScheduleMode } from './item'

export interface SerializedDailyActivity extends Omit<DailyActivity, 'firstOpenedAt'> {
  firstOpenedAt: string
}

/**
 * サポートするクラウドプロバイダー
 */
export type CloudProvider = 's3-compatible' | 'webdav' | 'dropbox' | 'azure-blob' | 'custom'

/**
 * シリアライズされたアイテムデータ（エクスポート形式）
 * エクスポート/バックアップ時に使用する形式で、Date型のフィールドがISO文字列に変換されています。
 * - v11 では schedule_mode ('none' | 'date' | 'datetime') と scheduled_date を明示出力
 * - v1〜v10 読込時は schedule_mode / scheduled_date が未定義
 * - scheduled_at: Date | null → string | null
 * - executed_at: Date | null → string | null
 * - created_at: Date → string
 */
export interface SerializedItem {
  id: string
  title: string
  amount: number
  type: ItemType
  categoryId?: string
  is_completed: boolean
  is_important: boolean
  schedule_mode?: ScheduleMode
  scheduled_at: string | null
  scheduled_date?: string | null
  executed_at: string | null
  created_at: string
  notes: string
  mealLog?: MealLog
  photos?: string[]
}

/**
 * シリアライズされた日課データ（エクスポート形式）
 * エクスポート/バックアップ時に使用する形式で、Date型のフィールドがISO文字列に変換されています。
 * - created_at: Date型 → ISO文字列
 */
export interface SerializedRoutine extends Omit<Routine, 'created_at'> {
  created_at: string
}

/**
 * シリアライズされた日課ログデータ（エクスポート形式）
 * エクスポート/バックアップ時に使用する形式で、Date型のフィールドがISO文字列に変換されています。
 * - completed_at: Date | null → string | null
 */
export interface SerializedRoutineLog extends Omit<RoutineLog, 'completed_at'> {
  completed_at: string | null
}

/**
 * シリアライズされた日タイトルデータ（エクスポート形式）
 * エクスポート/バックアップ時に使用する形式で、Date型のフィールドがISO文字列に変換されています。
 * - created_at: Date型 → ISO文字列
 */
export interface SerializedDayTitle extends Omit<DayTitle, 'created_at'> {
  created_at: string
}

/**
 * シリアライズされたアプリ設定データ（エクスポート形式）
 * エクスポート/バックアップ時に使用する形式で、Date型のフィールドがISO文字列に変換されています。
 * - updated_at: Date型 → ISO文字列
 */
export interface SerializedAppSettings extends Omit<AppSettings, 'updated_at'> {
  updated_at: string
}

/**
 * シリアライズされた健康データ（エクスポート形式）
 * エクスポート/バックアップ時に使用する形式で、Date型のフィールドがISO文字列に変換されています。
 * - created_at, updated_at: Date型 → ISO文字列（例: "2024-01-15T10:00:00.000Z"）
 * - その他のフィールドは元の型のまま保持
 * インポート/復元時はこの形式から元のHealthData型に変換して保存します。
 */
export interface SerializedHealthData extends Omit<HealthData, 'created_at' | 'updated_at'> {
  created_at: string
  updated_at: string
}

/**
 * クラウドバックアップの圧縮設定
 * - gzip: gzip 圧縮 JSON (.json.gz)（既定・推奨）
 * - none: 非圧縮 JSON (.json)
 */
export type CloudBackupCompression = 'gzip' | 'none'

/**
 * クラウドバックアップ設定のデータ構造
 */
export interface CloudBackupConfig {
  id: string // 設定ID（UUID）
  provider: CloudProvider // プロバイダー種別
  name: string // 設定名（ユーザーが識別しやすい名前）

  // S3互換の設定
  endpoint?: string // エンドポイントURL（例: https://s3.amazonaws.com）
  region?: string // リージョン（例: us-east-1）
  bucket?: string // バケット名
  accessKeyId?: string // アクセスキーID（暗号化済み）
  secretAccessKey?: string // シークレットアクセスキー（暗号化済み）

  // カスタムプロバイダーの設定
  customEndpoint?: string // カスタムエンドポイント
  customHeaders?: Record<string, string> // カスタムヘッダー（暗号化済み）

  isEnabled: boolean // この設定を有効にするか
  autoBackup: boolean // 自動バックアップを有効にするか
  autoBackupInterval?: number // 自動バックアップの間隔（時間）
  compression?: CloudBackupCompression // 圧縮設定（未設定時は 'gzip'）

  created_at: Date // 作成日時
  updated_at: Date // 更新日時
  last_backup_at?: Date // 最終バックアップ日時
}

/**
 * バックアップ履歴のデータ構造
 */
export interface BackupHistory {
  id: string // 履歴ID（UUID）
  configId: string // 使用した設定のID
  status: 'success' | 'failed' | 'in-progress' // バックアップ状態
  type: 'manual' | 'auto' // バックアップ種別
  size?: number // 実際の保存・転送バイト数（圧縮時は圧縮後サイズ）
  uncompressedSize?: number // 圧縮前のJSONバイト数（任意）
  format?: 'gzip' | 'json' // 保存形式（任意）
  itemCount?: number // バックアップしたアイテム数
  error?: string // エラーメッセージ（失敗時）
  remotePath?: string // リモートパス
  created_at: Date // バックアップ実行日時
}

/**
 * クラウドへのバイナリアップロードペイロード
 */
export interface CloudUploadPayload {
  blob: Blob
  filename: string
  contentType: 'application/gzip' | 'application/json'
  size: number
}

/**
 * クラウドからのストリームダウンロード結果
 */
export interface CloudDownloadResult {
  stream: ReadableStream<Uint8Array>
  contentLength?: number
  contentType?: string
}

/**
 * クラウド転送時の進捗・中断オプション
 */
export interface CloudTransferOptions {
  signal?: AbortSignal
  onProgress?: (loaded: number, total?: number) => void
}

/**
 * バックアップデータの構造（エクスポートと同じ形式）
 * すべてのDate型フィールドはISO文字列形式でシリアライズされています。
 */
export interface SerializedPreset {
  id: string
  title: string
  schedule_mode?: ScheduleMode
  time: string | null
  type: ItemType
  categoryId?: string
  amount: number
  notes: string
  created_at: string
}

export interface BackupData {
  version: number
  exportedAt: string
  items: SerializedItem[]
  expenseCategories?: ExpenseCategory[]
  presets?: SerializedPreset[]
  routines?: SerializedRoutine[]
  routineLogs?: SerializedRoutineLog[]
  dayTitles?: SerializedDayTitle[]
  appSettings?: SerializedAppSettings[]
  healthData?: SerializedHealthData[]
  dailyActivities?: SerializedDailyActivity[]
}
