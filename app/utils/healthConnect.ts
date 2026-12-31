/**
 * Health Connect 連携ユーティリティ
 * Capacitorネイティブプラグインの呼び出しと、日次健康データの競合解決マージ・差分書き込み計算を提供します。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import dayjs from 'dayjs'
import type {
  HealthData,
  HealthConnectMetricValueMap,
  HealthConnectSyncMetadata,
  SleepSession,
} from '~/types/item'
import {
  areSleepSessionsEqual,
  calculateTotalSleepHours,
  normalizeSleepSessionsForDate,
} from '~/utils/sleepSessions'

/**
 * Health Connect連携対象の7項目キー
 */
export type HealthConnectMetricKey
  = | 'steps'
    | 'sleep'
    | 'heartRate'
    | 'weight'
    | 'bodyFatPercentage'
    | 'waterIntake'
    | 'exerciseMinutes'

/**
 * スカラー値の連携項目キー（睡眠以外の6項目）
 */
export type HealthConnectScalarMetricKey = Exclude<HealthConnectMetricKey, 'sleep'>

/**
 * 加算・累積型の連携項目キー（他アプリ記録との差分書き込み対象）
 */
export type HealthConnectAdditiveMetricKey = 'steps' | 'waterIntake' | 'exerciseMinutes'

export const HEALTH_CONNECT_METRICS: HealthConnectMetricKey[] = [
  'steps',
  'sleep',
  'heartRate',
  'weight',
  'bodyFatPercentage',
  'waterIntake',
  'exerciseMinutes',
]

export const HEALTH_CONNECT_SCALAR_METRICS: HealthConnectScalarMetricKey[] = [
  'steps',
  'heartRate',
  'weight',
  'bodyFatPercentage',
  'waterIntake',
  'exerciseMinutes',
]

export const HEALTH_CONNECT_ADDITIVE_METRICS: HealthConnectAdditiveMetricKey[] = [
  'steps',
  'waterIntake',
  'exerciseMinutes',
]

/**
 * 項目ごとの読み取り・書き込み権限状態
 */
export interface MetricPermissionState {
  read: boolean
  write: boolean
}

export type HealthConnectPermissionsMap = Record<HealthConnectMetricKey, MetricPermissionState>

/**
 * Health Connect利用可否ステータス
 */
export interface HealthConnectAvailabilityResult {
  available: boolean
  status: 'available' | 'provider_update_required' | 'unavailable'
  platform: string
}

/**
 * Health Connect権限確認結果
 */
export interface HealthConnectPermissionsResult {
  permissions: HealthConnectPermissionsMap
  allGranted: boolean
  anyReadGranted: boolean
  anyWriteGranted: boolean
}

/**
 * Health Connectから取得した1日分の集計データおよびステータス情報
 */
export interface HealthConnectDailyPayload {
  date: string
  steps?: number
  sleepHours?: number
  sleepSessions?: SleepSession[]
  heartRate?: number
  weight?: number
  bodyFatPercentage?: number
  waterIntake?: number
  exerciseMinutes?: number
  /** 他アプリ（DataOrigin != Tasket）由来の項目別集計値 */
  externalValues?: HealthConnectMetricValueMap
  /** Tasket自身（DataOrigin == Tasket）由来の項目別集計値 */
  tasketValues?: HealthConnectMetricValueMap
  /** 他アプリ由来の心拍数サンプルが存在するか */
  hasExternalHeartRate?: boolean
  /** TasketレコードのclientRecordVersionマップ */
  clientRecordVersions?: Partial<Record<HealthConnectMetricKey, number>>
  /** Tasketが作成済みの睡眠セッションclientRecordId一覧 */
  tasketSleepClientRecordIds?: string[]
  /** 読み取りに成功し値が存在した項目 */
  readFields?: HealthConnectMetricKey[]
  /** 読み取りに成功したが当日データが0件だった項目 */
  emptyFields?: HealthConnectMetricKey[]
  /** 読み取り権限が未許可のためスキップされた項目 */
  skippedPermissionFields?: HealthConnectMetricKey[]
  /** 読み取り中にエラーが発生した項目 */
  failedFields?: HealthConnectMetricKey[]
  /** 項目別のエラー詳細メッセージ */
  fieldErrors?: Partial<Record<HealthConnectMetricKey, string>>
}

/**
 * Health Connectから期間取得した結果
 */
export interface HealthConnectDateRangeResult {
  days: HealthConnectDailyPayload[]
}

/**
 * Health Connectへ書き込む1日分のデータ
 */
export interface HealthConnectWritePayload {
  steps?: number
  sleepSessions?: SleepSession[]
  heartRate?: number
  weight?: number
  bodyFatPercentage?: number
  waterIntake?: number
  exerciseMinutes?: number
  /** 前回同期時点で把握している他アプリ由来の集計値 */
  externalValues?: HealthConnectMetricValueMap
  /** 前回同期時点の項目別 clientRecordVersion */
  clientRecordVersions?: Partial<Record<HealthConnectMetricKey, number>>
  /** 前回同期時点でTasketが管理していた睡眠セッションclientRecordId一覧 */
  previousSleepClientRecordIds?: string[]
}

/**
 * Health Connectへの書き込み結果
 */
export interface HealthConnectWriteResult {
  writtenFields: HealthConnectMetricKey[]
  skippedPermissionFields: HealthConnectMetricKey[]
  invalidFields?: HealthConnectMetricKey[]
  localOnlyFields?: HealthConnectMetricKey[]
  failedFields?: HealthConnectMetricKey[]
  fieldErrors?: Partial<Record<HealthConnectMetricKey, string>>
  externalValues?: HealthConnectMetricValueMap
  tasketValues?: HealthConnectMetricValueMap
  clientRecordVersions?: Partial<Record<HealthConnectMetricKey, number>>
  tasketSleepClientRecordIds?: string[]
  pendingDeleteSleepClientRecordIds?: string[]
  /** 書き込み時に他アプリ由来の心拍数サンプルを確認できたか */
  hasExternalHeartRate?: boolean
}

/**
 * ネイティブファイルエクスポート結果
 */
export interface NativeFileExportResult {
  saved: boolean
  uri?: string
  bytesWritten?: number
}

export interface NativeFileExportSessionResult {
  sessionId: string
}

export interface NativeFileExportChunkResult {
  bytesWritten: number
}

/**
 * Capacitorネイティブプラグインのインターフェース定義
 */
export interface HealthConnectPluginInterface {
  isAvailable(): Promise<HealthConnectAvailabilityResult>
  checkPermissions(): Promise<HealthConnectPermissionsResult>
  requestPermissions(): Promise<HealthConnectPermissionsResult>
  openHealthConnectSettings(): Promise<void>
  readDailyData(options: { date: string }): Promise<HealthConnectDailyPayload>
  readDateRangeData(options: { startDate: string, endDate: string }): Promise<HealthConnectDateRangeResult>
  writeDailyData(options: { date: string, data: HealthConnectWritePayload }): Promise<HealthConnectWriteResult>
  exportFile(options: { filename: string, content: string, mimeType: string }): Promise<NativeFileExportResult>
  beginFileExport(options: { filename: string, mimeType: string }): Promise<NativeFileExportSessionResult>
  writeFileExportChunk(options: { sessionId: string, chunkBase64: string }): Promise<NativeFileExportChunkResult>
  finishFileExport(options: { sessionId: string }): Promise<NativeFileExportResult>
  abortFileExport(options: { sessionId: string }): Promise<{ aborted: boolean }>
}

const HealthConnectNativePlugin = registerPlugin<HealthConnectPluginInterface>('HealthConnect')

/**
 * 現在の実行環境がCapacitorのネイティブアプリかどうかを判定
 */
export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform()
  }
  catch {
    return false
  }
}

/**
 * 現在の実行環境がAndroidネイティブアプリかどうかを判定
 */
export function isAndroidNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'
  }
  catch {
    return false
  }
}

/**
 * デフォルトの空権限マップを生成
 */
export function createEmptyPermissionsMap(): HealthConnectPermissionsMap {
  return {
    steps: { read: false, write: false },
    sleep: { read: false, write: false },
    heartRate: { read: false, write: false },
    weight: { read: false, write: false },
    bodyFatPercentage: { read: false, write: false },
    waterIntake: { read: false, write: false },
    exerciseMinutes: { read: false, write: false },
  }
}

/**
 * Health Connectの利用可否を取得（Web/PWA環境では安全にunavailableを返す）
 */
export async function checkHealthConnectAvailability(): Promise<HealthConnectAvailabilityResult> {
  if (!isAndroidNativeApp()) {
    return {
      available: false,
      status: 'unavailable',
      platform: Capacitor.getPlatform?.() || 'web',
    }
  }

  try {
    return await HealthConnectNativePlugin.isAvailable()
  }
  catch (error) {
    console.error('Failed to check Health Connect availability:', error)
    return {
      available: false,
      status: 'unavailable',
      platform: 'android',
    }
  }
}

/**
 * Health Connectの現在の権限状態を取得
 */
export async function getHealthConnectPermissions(): Promise<HealthConnectPermissionsResult> {
  if (!isAndroidNativeApp()) {
    return {
      permissions: createEmptyPermissionsMap(),
      allGranted: false,
      anyReadGranted: false,
      anyWriteGranted: false,
    }
  }

  return await HealthConnectNativePlugin.checkPermissions()
}

/**
 * Health Connectのアクセス権限をユーザーに要求
 */
export async function requestHealthConnectPermissions(): Promise<HealthConnectPermissionsResult> {
  if (!isAndroidNativeApp()) {
    return {
      permissions: createEmptyPermissionsMap(),
      allGranted: false,
      anyReadGranted: false,
      anyWriteGranted: false,
    }
  }

  return await HealthConnectNativePlugin.requestPermissions()
}

/**
 * Health Connectアプリの設定画面を開く
 */
export async function openHealthConnectSettings(): Promise<void> {
  if (!isAndroidNativeApp()) {
    return
  }
  await HealthConnectNativePlugin.openHealthConnectSettings()
}

/**
 * 指定日（YYYY-MM-DD）の健康データをHealth Connectから読み取る
 */
export async function readHealthConnectDailyData(date: string): Promise<HealthConnectDailyPayload> {
  if (!isAndroidNativeApp()) {
    throw new Error('Health Connect is only available on Android app')
  }
  return await HealthConnectNativePlugin.readDailyData({ date })
}

/**
 * 指定期間（startDate〜endDate）の健康データをHealth Connectから一括読み取る
 */
export async function readHealthConnectDateRangeData(
  startDate: string,
  endDate: string,
): Promise<HealthConnectDailyPayload[]> {
  if (!isAndroidNativeApp()) {
    throw new Error('Health Connect is only available on Android app')
  }
  const result = await HealthConnectNativePlugin.readDateRangeData({ startDate, endDate })
  return result.days || []
}

/**
 * 指定日（YYYY-MM-DD）の健康データをHealth Connectへ書き込む
 */
export async function writeHealthConnectDailyData(
  date: string,
  data: HealthConnectWritePayload,
): Promise<HealthConnectWriteResult> {
  if (!isAndroidNativeApp()) {
    throw new Error('Health Connect is only available on Android app')
  }
  return await HealthConnectNativePlugin.writeDailyData({ date, data })
}

/**
 * Androidネイティブ環境でのファイル保存/共有を実行（小規模テキスト用）
 */
export async function exportFileOnAndroid(
  filename: string,
  content: string,
  mimeType: string,
): Promise<boolean> {
  if (!isAndroidNativeApp()) {
    return false
  }
  const result = await HealthConnectNativePlugin.exportFile({ filename, content, mimeType })
  return result.saved
}

const ANDROID_EXPORT_CHUNK_BYTES = 512 * 1024

/**
 * Uint8Array をスタックオーバーフローを起こさずに Base64 文字列へ変換する
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return ''
  const sliceSize = 0x8000
  const parts: string[] = []
  for (let i = 0; i < bytes.byteLength; i += sliceSize) {
    const slice = bytes.subarray(i, Math.min(i + sliceSize, bytes.byteLength))
    parts.push(String.fromCharCode(...slice))
  }
  return btoa(parts.join(''))
}

/**
 * Androidネイティブ環境での大容量・バイナリストリームのチャンク分割保存/共有を実行する。
 * Capacitor Bridge への巨大文字列転送を避けるため 512 KiB 単位で逐次送信し、
 * エラーまたはキャンセル時は必ず abortFileExport を呼んで一時ファイル／IS_PENDING エントリを削除する。
 */
export async function exportStreamOnAndroid(
  filename: string,
  mimeType: string,
  stream: ReadableStream<Uint8Array>,
  options: {
    totalBytes?: number
    chunkBytes?: number
    signal?: AbortSignal
    onProgress?: (progress: {
      stage: 'saving'
      indeterminate: boolean
      percent?: number
      bytesProcessed: number
      totalBytes?: number
    }) => void
    plugin?: Pick<HealthConnectPluginInterface, 'beginFileExport' | 'writeFileExportChunk' | 'finishFileExport' | 'abortFileExport'>
  } = {},
): Promise<{ saved: boolean, uri?: string, bytesWritten: number }> {
  const plugin = options.plugin ?? HealthConnectNativePlugin
  if (!options.plugin && !isAndroidNativeApp()) {
    return { saved: false, bytesWritten: 0 }
  }

  const chunkBytes = options.chunkBytes ?? ANDROID_EXPORT_CHUNK_BYTES
  const { signal, totalBytes, onProgress } = options

  if (signal?.aborted) {
    await stream.cancel().catch(() => {})
    throw new DOMException('Aborted', 'AbortError')
  }

  const { sessionId } = await plugin.beginFileExport({ filename, mimeType })
  const reader = stream.getReader()
  let pending: Uint8Array[] = []
  let pendingSize = 0
  let bytesWritten = 0
  let committed = false

  const flushPending = async () => {
    if (pendingSize === 0) return
    const merged = new Uint8Array(pendingSize)
    let offset = 0
    for (const part of pending) {
      merged.set(part, offset)
      offset += part.byteLength
    }
    pending = []
    pendingSize = 0

    const chunkBase64 = uint8ArrayToBase64(merged)
    const res = await plugin.writeFileExportChunk({ sessionId, chunkBase64 })
    bytesWritten = res.bytesWritten
    onProgress?.(
      totalBytes && totalBytes > 0
        ? {
            stage: 'saving',
            indeterminate: false,
            percent: Math.min(100, Math.round((bytesWritten / totalBytes) * 100)),
            bytesProcessed: bytesWritten,
            totalBytes,
          }
        : {
            stage: 'saving',
            indeterminate: true,
            bytesProcessed: bytesWritten,
          },
    )
  }

  try {
    while (true) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      const { value, done } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        let offset = 0
        while (offset < value.byteLength) {
          const remainingCapacity = chunkBytes - pendingSize
          const take = Math.min(remainingCapacity, value.byteLength - offset)
          pending.push(value.subarray(offset, offset + take))
          pendingSize += take
          offset += take
          if (pendingSize >= chunkBytes) {
            if (signal?.aborted) {
              throw new DOMException('Aborted', 'AbortError')
            }
            await flushPending()
          }
        }
      }
    }

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    await flushPending()

    // 最終チャンク送信中にキャンセルされた場合、保存確定（finishFileExport）前に中断してクリーンアップする
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }

    const finished = await plugin.finishFileExport({ sessionId })
    committed = true
    return {
      saved: finished.saved,
      uri: finished.uri,
      bytesWritten: finished.bytesWritten ?? bytesWritten,
    }
  }
  catch (error) {
    await reader.cancel().catch(() => {})
    if (!committed) {
      await plugin.abortFileExport({ sessionId }).catch(() => {})
    }
    throw error
  }
  finally {
    reader.releaseLock()
  }
}

function isAdditiveMetric(field: HealthConnectScalarMetricKey): field is HealthConnectAdditiveMetricKey {
  return (HEALTH_CONNECT_ADDITIVE_METRICS as readonly string[]).includes(field)
}

/**
 * 睡眠セッションがTasketからHealth Connectへの書き込み対象（Tasket作成）かどうかを判定
 * 他アプリ由来（'external'）や他アプリ由来をローカル編集したもの（'manual'）は書き戻さない
 */
export function isTasketWritableSleepSession(session: SleepSession): boolean {
  const source = session.source ?? 'tasket'
  return source === 'tasket'
}

export interface MergeHealthConnectOptions {
  /** フォーム上で未保存のまま編集中の項目（上書き保護対象） */
  dirtyMetrics?: Iterable<HealthConnectMetricKey>
}

export interface MergeHealthConnectResult {
  mergedData: Partial<HealthData> & { date: string }
  updatedFields: HealthConnectMetricKey[]
  skippedManualFields: HealthConnectMetricKey[]
  skippedPermissionFields: HealthConnectMetricKey[]
  failedFields: HealthConnectMetricKey[]
  fieldErrors: Partial<Record<HealthConnectMetricKey, string>>
  hasChanges: boolean
  hasMetadataChanges: boolean
  allFailed: boolean
  allPermissionDenied: boolean
}

/**
 * Health Connectから取得した1日分のデータをTasketの既存HealthDataにマージする
 * ルール:
 * - 項目単位で判定し、Tasket側が未入力（undefined）または前回HC同期値（healthConnectSync）と同じ項目のみHC最新値で更新
 * - フォームで未保存編集中の項目（dirtyMetrics）およびTasket側で手動編集済みの項目は保護し、上書きしない
 * - 加算型項目で他アプリ由来合計より小さい値へ手動修正されていた場合もローカル上書きとして保護する
 * - 読み取り失敗項目（failedFields）や権限未許可項目（skippedPermissionFields）は同期済みとして扱わない
 */
export function mergeHealthConnectDailyData(
  existing: HealthData | undefined,
  incoming: HealthConnectDailyPayload,
  date: string,
  options?: MergeHealthConnectOptions,
): MergeHealthConnectResult {
  const dirtySet = new Set<HealthConnectMetricKey>(options?.dirtyMetrics ?? [])
  const failedFields: HealthConnectMetricKey[] = [...(incoming.failedFields ?? [])]
  const skippedPermissionFields: HealthConnectMetricKey[] = [...(incoming.skippedPermissionFields ?? [])]
  const fieldErrors: Partial<Record<HealthConnectMetricKey, string>> = { ...(incoming.fieldErrors ?? {}) }
  const failedSet = new Set<HealthConnectMetricKey>(failedFields)
  const skippedPermSet = new Set<HealthConnectMetricKey>(skippedPermissionFields)

  const hasExplicitStatus
    = incoming.readFields !== undefined
      || incoming.emptyFields !== undefined
      || incoming.failedFields !== undefined
      || incoming.skippedPermissionFields !== undefined

  const succeededReadCount = (incoming.readFields?.length ?? 0) + (incoming.emptyFields?.length ?? 0)
  const allPermissionDenied
    = hasExplicitStatus
      && skippedPermissionFields.length === HEALTH_CONNECT_METRICS.length
      && succeededReadCount === 0
      && failedFields.length === 0
  const allFailed
    = hasExplicitStatus
      && failedFields.length > 0
      && succeededReadCount === 0

  const prevSync: HealthConnectSyncMetadata = {
    ...(existing?.healthConnectSync || {}),
    externalValues: { ...(existing?.healthConnectSync?.externalValues || {}) },
    tasketValues: { ...(existing?.healthConnectSync?.tasketValues || {}) },
    clientRecordVersions: { ...(existing?.healthConnectSync?.clientRecordVersions || {}) },
  }

  const mergedData: Partial<HealthData> & { date: string } = {
    ...(existing || {}),
    date,
  }

  const updatedFields: HealthConnectMetricKey[] = []
  const skippedManualFields: HealthConnectMetricKey[] = []
  let hasMetadataChanges = false

  if (allFailed || allPermissionDenied) {
    return {
      mergedData,
      updatedFields,
      skippedManualFields,
      skippedPermissionFields,
      failedFields,
      fieldErrors,
      hasChanges: false,
      hasMetadataChanges: false,
      allFailed,
      allPermissionDenied,
    }
  }

  // 由来別メタデータ・バージョンの反映（読み取り失敗・権限不足の項目は除外）
  if (incoming.externalValues) {
    for (const field of HEALTH_CONNECT_SCALAR_METRICS) {
      if (failedSet.has(field) || skippedPermSet.has(field)) continue
      const extVal = incoming.externalValues[field]
      if (extVal !== undefined && prevSync.externalValues?.[field] !== extVal) {
        prevSync.externalValues![field] = extVal
        hasMetadataChanges = true
      }
    }
  }
  if (incoming.tasketValues) {
    for (const field of HEALTH_CONNECT_SCALAR_METRICS) {
      if (failedSet.has(field) || skippedPermSet.has(field)) continue
      const tasketVal = incoming.tasketValues[field]
      if (tasketVal !== undefined && prevSync.tasketValues?.[field] !== tasketVal) {
        prevSync.tasketValues![field] = tasketVal
        hasMetadataChanges = true
      }
    }
  }
  if (
    incoming.hasExternalHeartRate !== undefined
    && !failedSet.has('heartRate')
    && !skippedPermSet.has('heartRate')
    && prevSync.hasExternalHeartRate !== incoming.hasExternalHeartRate
  ) {
    prevSync.hasExternalHeartRate = incoming.hasExternalHeartRate
    hasMetadataChanges = true
  }
  if (incoming.clientRecordVersions) {
    for (const field of HEALTH_CONNECT_METRICS) {
      if (failedSet.has(field) || skippedPermSet.has(field)) continue
      const ver = incoming.clientRecordVersions[field]
      if (typeof ver === 'number' && ver > (prevSync.clientRecordVersions?.[field] ?? 0)) {
        prevSync.clientRecordVersions![field] = ver
        hasMetadataChanges = true
      }
    }
  }
  if (
    incoming.tasketSleepClientRecordIds !== undefined
    && !failedSet.has('sleep')
    && !skippedPermSet.has('sleep')
  ) {
    prevSync.tasketSleepClientRecordIds = [...incoming.tasketSleepClientRecordIds]
    hasMetadataChanges = true
  }

  // スカラー6項目のマージ判定
  for (const field of HEALTH_CONNECT_SCALAR_METRICS) {
    if (failedSet.has(field) || skippedPermSet.has(field)) {
      continue
    }

    const incomingVal = incoming[field]
    if (typeof incomingVal !== 'number' || Number.isNaN(incomingVal)) {
      continue
    }

    if (dirtySet.has(field)) {
      skippedManualFields.push(field)
      continue
    }

    const currentVal = existing?.[field]
    const lastSyncedVal = prevSync[field]
    const prevExternalVal = existing?.healthConnectSync?.externalValues?.[field]

    // 加算型項目で他アプリ由来合計より小さい値へ手動修正されていた場合はローカル優先値として保護
    const isAdditiveLocalReduction
      = isAdditiveMetric(field)
        && currentVal !== undefined
        && prevExternalVal !== undefined
        && currentVal < prevExternalVal

    const isUnmodifiedInTasket
      = !isAdditiveLocalReduction
        && (currentVal === undefined || currentVal === lastSyncedVal)

    if (isUnmodifiedInTasket) {
      const valueChanged = currentVal !== incomingVal || prevSync[field] !== incomingVal
      mergedData[field] = incomingVal
      prevSync[field] = incomingVal
      if (valueChanged) {
        updatedFields.push(field)
      }
    }
    else {
      skippedManualFields.push(field)
    }
  }

  // 睡眠（sleepSessions / sleepHours）のマージ判定
  if (!failedSet.has('sleep') && !skippedPermSet.has('sleep')) {
    const incomingSessions = normalizeSleepSessionsForDate(date, incoming.sleepSessions)
    const incomingSleepHours = incomingSessions.length > 0
      ? calculateTotalSleepHours(incomingSessions, date)
      : (typeof incoming.sleepHours === 'number' && !Number.isNaN(incoming.sleepHours) ? incoming.sleepHours : undefined)

    if (incomingSessions.length > 0 || incomingSleepHours !== undefined) {
      if (dirtySet.has('sleep')) {
        skippedManualFields.push('sleep')
      }
      else {
        const currentSessions = existing?.sleepSessions
        const currentHours = existing?.sleepHours
        const hasExistingSleep = (currentSessions && currentSessions.length > 0) || currentHours !== undefined
        const hasManualEditedExternalSession = (currentSessions ?? []).some(s => s.source === 'manual')

        const isSleepUnmodifiedInTasket
          = !hasManualEditedExternalSession
            && (
              !hasExistingSleep
              || (
                currentHours === prevSync.sleepHours
                && areSleepSessionsEqual(currentSessions, prevSync.sleepSessions)
              )
            )

        if (isSleepUnmodifiedInTasket) {
          const sessionsChanged = !areSleepSessionsEqual(currentSessions, incomingSessions)
          const hoursChanged = currentHours !== incomingSleepHours

          if (incomingSessions.length > 0) {
            mergedData.sleepSessions = incomingSessions
            prevSync.sleepSessions = incomingSessions
          }
          if (incomingSleepHours !== undefined) {
            mergedData.sleepHours = incomingSleepHours
            prevSync.sleepHours = incomingSleepHours
          }

          if (sessionsChanged || hoursChanged) {
            updatedFields.push('sleep')
          }
        }
        else {
          skippedManualFields.push('sleep')
        }
      }
    }
  }

  prevSync.syncedAt = new Date().toISOString()
  mergedData.healthConnectSync = prevSync

  return {
    mergedData,
    updatedFields,
    skippedManualFields,
    skippedPermissionFields,
    failedFields,
    fieldErrors,
    hasChanges: updatedFields.length > 0,
    hasMetadataChanges,
    allFailed,
    allPermissionDenied,
  }
}

/**
 * Tasketの健康データからHealth Connectへ書き込むべき差分ペイロードを構築する
 * ルール:
 * - 新規入力された項目、または前回HC同期値（healthConnectSync）から変更された項目のみ書き込む
 * - 心拍数（heartRate）は他アプリ由来の記録が存在する日（hasExternalHeartRate === true）はHCへ書き込まずローカル優先保持とする
 * - 睡眠（sleep）は Tasket由来の sleepSessions（source !== 'external' && source !== 'manual'）の追加・変更・全削除がある場合、または前回削除未完了のセッションがある場合に書き込む
 */
export function buildHealthConnectWritePayload(
  healthData: Partial<HealthData> & { date: string },
  previousSync?: HealthConnectSyncMetadata,
): {
  payload: HealthConnectWritePayload
  targetFields: HealthConnectMetricKey[]
  localOnlyFields: HealthConnectMetricKey[]
} {
  const syncMeta = previousSync ?? healthData.healthConnectSync
  const payload: HealthConnectWritePayload = {}
  const targetFields: HealthConnectMetricKey[] = []
  const localOnlyFields: HealthConnectMetricKey[] = []

  for (const field of HEALTH_CONNECT_SCALAR_METRICS) {
    const value = healthData[field]
    if (typeof value === 'number' && !Number.isNaN(value) && value >= 0) {
      if (value !== syncMeta?.[field]) {
        // 他アプリ由来の心拍数サンプルが存在する日の心拍数編集はTasketローカル優先保持としHCへ書き込まない
        if (field === 'heartRate' && syncMeta?.hasExternalHeartRate) {
          localOnlyFields.push('heartRate')
          continue
        }
        payload[field] = value
        targetFields.push(field)
      }
    }
  }

  // 睡眠セッションの書き込み対象判定（未編集の他アプリ由来 'external' やローカル編集 'manual' はHCへ書き戻さない）
  const normalizedSessions = normalizeSleepSessionsForDate(healthData.date, healthData.sleepSessions)
  const writableSessions = normalizedSessions.filter(isTasketWritableSleepSession)
  const prevSyncedSessions = normalizeSleepSessionsForDate(healthData.date, syncMeta?.sleepSessions)
  const prevWritableSessions = prevSyncedSessions.filter(isTasketWritableSleepSession)
  const hasPendingDeletes = (syncMeta?.pendingDeleteSleepClientRecordIds?.length ?? 0) > 0
  const hadPrevTasketSleepIds = (syncMeta?.tasketSleepClientRecordIds?.length ?? 0) > 0

  if (writableSessions.length > 0) {
    if (!areSleepSessionsEqual(writableSessions, prevWritableSessions) || hasPendingDeletes) {
      payload.sleepSessions = writableSessions
      targetFields.push('sleep')
    }
  }
  else if (prevWritableSessions.length > 0 || hadPrevTasketSleepIds || hasPendingDeletes) {
    // 以前Tasket由来の睡眠セッションが存在していたが0件に削除された場合（または削除再試行が必要な場合）
    payload.sleepSessions = []
    targetFields.push('sleep')
  }
  else if (normalizedSessions.length > 0 && !areSleepSessionsEqual(normalizedSessions, prevSyncedSessions)) {
    // 他アプリ由来セッションのみをローカル編集('manual')した場合
    localOnlyFields.push('sleep')
  }

  if (targetFields.length > 0) {
    if (syncMeta?.externalValues) {
      payload.externalValues = { ...syncMeta.externalValues }
    }
    if (syncMeta?.clientRecordVersions) {
      payload.clientRecordVersions = { ...syncMeta.clientRecordVersions }
    }
    const prevIds = new Set<string>([
      ...(syncMeta?.tasketSleepClientRecordIds ?? []),
      ...(syncMeta?.pendingDeleteSleepClientRecordIds ?? []),
    ])
    for (const s of prevWritableSessions) {
      if (s.clientRecordId) {
        prevIds.add(s.clientRecordId)
      }
    }
    if (prevIds.size > 0) {
      payload.previousSleepClientRecordIds = [...prevIds]
    }
  }

  return {
    payload,
    targetFields,
    localOnlyFields,
  }
}

/**
 * Health Connectへの書き込み結果に基づいて同期メタデータ（healthConnectSync）を更新する
 * 失敗した項目（failedFields）や権限未許可の項目（skippedPermissionFields）は同期済みとしてマークしない
 */
export function applyWrittenFieldsToSyncMetadata(
  healthData: Partial<HealthData> & { date: string },
  writtenFields: HealthConnectMetricKey[],
  writtenPayload: HealthConnectWritePayload,
  writeResult?: Partial<HealthConnectWriteResult>,
): HealthConnectSyncMetadata {
  const failedSet = new Set<HealthConnectMetricKey>(writeResult?.failedFields ?? [])
  const prevSync = healthData.healthConnectSync || {}

  const nextSync: HealthConnectSyncMetadata = {
    ...prevSync,
    externalValues: { ...(prevSync.externalValues || {}), ...(writeResult?.externalValues || {}) },
    tasketValues: { ...(prevSync.tasketValues || {}), ...(writeResult?.tasketValues || {}) },
    clientRecordVersions: { ...(prevSync.clientRecordVersions || {}), ...(writeResult?.clientRecordVersions || {}) },
  }

  if (writeResult?.tasketSleepClientRecordIds !== undefined) {
    nextSync.tasketSleepClientRecordIds = [...writeResult.tasketSleepClientRecordIds]
  }
  if (writeResult?.pendingDeleteSleepClientRecordIds !== undefined) {
    nextSync.pendingDeleteSleepClientRecordIds = [...writeResult.pendingDeleteSleepClientRecordIds]
  }
  if (writeResult?.hasExternalHeartRate) {
    nextSync.hasExternalHeartRate = true
  }

  let anySucceeded = false

  for (const field of writtenFields) {
    if (failedSet.has(field)) {
      continue
    }
    anySucceeded = true

    if (field === 'sleep') {
      const normalizedAll = normalizeSleepSessionsForDate(healthData.date, healthData.sleepSessions)
      nextSync.sleepSessions = normalizedAll
      nextSync.sleepHours = calculateTotalSleepHours(normalizedAll, healthData.date) ?? healthData.sleepHours
      if (writeResult?.tasketSleepClientRecordIds === undefined && writtenPayload.sleepSessions) {
        nextSync.tasketSleepClientRecordIds = writtenPayload.sleepSessions.map(
          (s, idx) => s.clientRecordId || `tasket-sleep-${healthData.date}-${idx}`,
        )
      }
    }
    else {
      const val = writtenPayload[field]
      if (val !== undefined) {
        nextSync[field] = val
        // プラグイン側から由来別内訳が返らなかった場合のフォールバック計算
        if (writeResult?.tasketValues?.[field] === undefined) {
          if (isAdditiveMetric(field)) {
            const extVal = nextSync.externalValues?.[field] ?? 0
            nextSync.tasketValues![field] = Math.max(0, val - extVal)
          }
          else {
            nextSync.tasketValues![field] = val
          }
        }
      }
    }
  }

  // 他アプリ由来合計より小さい値へ減少修正され Tasket レコード削除＋ローカル保護となった項目のメタデータ反映
  // （読み取り権限不足で externalValues が確認できなかった場合は、後で権限付与時に再送できるよう同期済み扱いにはしない）
  for (const field of writeResult?.localOnlyFields ?? []) {
    if (failedSet.has(field) || field === 'sleep') {
      continue
    }
    const verifiedExtVal = writeResult?.externalValues?.[field]
    const val = writtenPayload[field]
    if (verifiedExtVal !== undefined && val !== undefined) {
      nextSync[field] = val
    }
  }

  if (anySucceeded) {
    nextSync.syncedAt = new Date().toISOString()
  }

  return nextSync
}

// ============================================
// 一括書き込み（期間選択）関連
// ============================================

/**
 * 一括書き込みの対象期間モード
 */
export type HealthConnectBulkWriteRangeMode = 'last30' | 'last90' | 'custom' | 'all'

/**
 * 一括書き込み期間の解決エラー理由
 */
export type HealthConnectBulkWriteRangeError
  = | 'missingDates'
    | 'invalidDate'
    | 'invalidOrder'
    | 'futureDate'
    | 'noData'

export type HealthConnectBulkWriteRangeResult
  = | { ok: true, startDate: string, endDate: string }
    | { ok: false, reason: HealthConnectBulkWriteRangeError }

const DATE_STRING_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function isValidDateString(value: string | undefined): value is string {
  if (!value || !DATE_STRING_PATTERN.test(value)) {
    return false
  }
  const parsed = dayjs(value)
  return parsed.isValid() && parsed.format('YYYY-MM-DD') === value
}

/**
 * 一括書き込みの対象期間（開始日・終了日）を解決する
 * - 直近N日は今日を含むN日間（既存の一括取得と同じ定義）
 * - 全期間はローカル健康データの最古日〜今日
 * - 期間指定は 開始 ≤ 終了 かつ 未来日不可
 */
export function resolveHealthConnectBulkWriteRange(
  mode: HealthConnectBulkWriteRangeMode,
  options: {
    today: string
    earliestDate?: string
    customStart?: string
    customEnd?: string
  },
): HealthConnectBulkWriteRangeResult {
  const { today } = options
  if (mode === 'last30' || mode === 'last90') {
    const days = mode === 'last30' ? 30 : 90
    return {
      ok: true,
      startDate: dayjs(today).subtract(days - 1, 'day').format('YYYY-MM-DD'),
      endDate: today,
    }
  }

  if (mode === 'all') {
    if (!isValidDateString(options.earliestDate) || options.earliestDate > today) {
      return { ok: false, reason: 'noData' }
    }
    return { ok: true, startDate: options.earliestDate, endDate: today }
  }

  const { customStart, customEnd } = options
  if (!customStart || !customEnd) {
    return { ok: false, reason: 'missingDates' }
  }
  if (!isValidDateString(customStart) || !isValidDateString(customEnd)) {
    return { ok: false, reason: 'invalidDate' }
  }
  if (customStart > customEnd) {
    return { ok: false, reason: 'invalidOrder' }
  }
  if (customEnd > today) {
    return { ok: false, reason: 'futureDate' }
  }
  return { ok: true, startDate: customStart, endDate: customEnd }
}

/**
 * 一括書き込みの事前プレビュー（見込み）
 * Health Connectは読み取らず、ローカルデータ・前回同期メタデータ・権限状態のみから算出する
 */
export interface HealthConnectBulkWritePlan {
  /** 期間内のローカル健康データ日数 */
  totalLocalDays: number
  /** 書き込み対象となる日付（昇順） */
  targetDates: string[]
  /** 書き込み対象日数 */
  targetDays: number
  /** 書き込み対象項目数（延べ） */
  targetFieldsCount: number
  /** 項目別の書き込み対象数 */
  perMetric: Partial<Record<HealthConnectMetricKey, number>>
  /** 書き込み対象項目がない（前回同期から変更なし）日数 */
  unchangedDays: number
  /** ローカル優先となる見込みの項目数（他アプリ心拍・他アプリ由来睡眠のみ手動編集） */
  localOnlyFieldsCount: number
  /** 権限不足で書き込めない見込みの項目数（書き込み権限なし、または加算型で読み取り権限なし） */
  permissionLimitedFieldsCount: number
}

/**
 * ローカルの健康データから一括書き込みの事前プレビューを算出する
 * 既存の差分判定（buildHealthConnectWritePayload）をそのまま利用する
 * @param dataList - 対象期間のローカル健康データ
 * @param permissions - 項目別の権限状態（未指定の場合はすべて許可として扱う）
 */
export function planHealthConnectBulkWrite(
  dataList: Array<Partial<HealthData> & { date: string }>,
  permissions?: Partial<HealthConnectPermissionsMap>,
): HealthConnectBulkWritePlan {
  const plan: HealthConnectBulkWritePlan = {
    totalLocalDays: 0,
    targetDates: [],
    targetDays: 0,
    targetFieldsCount: 0,
    perMetric: {},
    unchangedDays: 0,
    localOnlyFieldsCount: 0,
    permissionLimitedFieldsCount: 0,
  }

  const sorted = [...dataList].sort((a, b) => a.date.localeCompare(b.date))
  for (const data of sorted) {
    plan.totalLocalDays++
    const { targetFields, localOnlyFields } = buildHealthConnectWritePayload(data, data.healthConnectSync)
    plan.localOnlyFieldsCount += localOnlyFields.length

    if (targetFields.length === 0) {
      plan.unchangedDays++
      continue
    }

    let effectiveCount = 0
    for (const field of targetFields) {
      const perm = permissions?.[field]
      const writeDenied = perm !== undefined && !perm.write
      // 加算型3項目と心拍数は、書き込み時に他アプリ記録を確認するため読み取り権限が必須（なければローカル保存のみ）
      const readRequiredDenied = perm !== undefined
        && !perm.read
        && field !== 'sleep'
        && (field === 'heartRate' || isAdditiveMetric(field as HealthConnectScalarMetricKey))
      if (writeDenied || readRequiredDenied) {
        plan.permissionLimitedFieldsCount++
        continue
      }
      effectiveCount++
      plan.perMetric[field] = (plan.perMetric[field] ?? 0) + 1
    }

    if (effectiveCount > 0) {
      plan.targetDays++
      plan.targetFieldsCount += effectiveCount
      plan.targetDates.push(data.date)
    }
  }

  return plan
}

/**
 * 一括書き込みの進捗
 */
export interface HealthConnectBulkWriteProgress {
  processedDays: number
  totalDays: number
  currentDate?: string
}

/**
 * 一括書き込みの結果サマリー
 */
export interface HealthConnectBulkWriteResult {
  totalDays: number
  processedDays: number
  /** 1項目以上書き込みに成功した日数 */
  writtenDays: number
  /** 書き込みに成功した項目数（延べ） */
  writtenFieldsCount: number
  /** 書き込み対象がなかった（変更なし）日数 */
  unchangedDays: number
  /** ローカル優先・ローカル保存のみとなった項目数 */
  localOnlyFieldsCount: number
  /** 権限不足でスキップされた項目数 */
  permissionSkippedFieldsCount: number
  /** 無効値でスキップされた項目数 */
  invalidFieldsCount: number
  /** 失敗した日数（例外または項目失敗を含む） */
  failedDays: number
  /** 失敗した項目数 */
  failedFieldsCount: number
  /** ユーザー操作で中止されたか */
  cancelled: boolean
  /** 連続エラーにより中断されたか */
  aborted: boolean
  /** 未処理で残った日数 */
  remainingDays: number
}

function normalizeSyncMetadataForComparison(meta?: HealthConnectSyncMetadata): Record<string, unknown> {
  const normalized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(meta ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (value === undefined) {
      continue
    }
    if (Array.isArray(value)) {
      if (value.length > 0) {
        normalized[key] = value
      }
      continue
    }
    if (value !== null && typeof value === 'object') {
      const inner = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
      if (inner.length > 0) {
        normalized[key] = Object.fromEntries(inner)
      }
      continue
    }
    normalized[key] = value
  }
  return normalized
}

/**
 * 同期メタデータに実質的な変更があるかを判定する
 * undefined・空オブジェクト・空配列は未設定と同一視し、キー順序の違いも無視する
 * （変更がない場合は不要な保存＝updated_at 更新・再同期を避けるために使用）
 */
export function hasHealthConnectSyncMetadataChanged(
  previous: HealthConnectSyncMetadata | undefined,
  next: HealthConnectSyncMetadata | undefined,
): boolean {
  return JSON.stringify(normalizeSyncMetadataForComparison(previous))
    !== JSON.stringify(normalizeSyncMetadataForComparison(next))
}
