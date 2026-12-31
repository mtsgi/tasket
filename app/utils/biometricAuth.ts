/**
 * Android ネイティブ生体認証（BiometricPrompt）ユーティリティ
 * Capacitor 自作プラグイン（BiometricAuth）の型安全ラッパーおよびエラーコード分類を提供します。
 */
import { registerPlugin } from '@capacitor/core'
import { isAndroidNativeApp } from '~/utils/healthConnect'

/**
 * Android 端末の生体認証利用可否ステータス
 */
export type AndroidBiometricAvailabilityStatus
  = | 'available'
    | 'not_enrolled'
    | 'no_hardware'
    | 'hw_unavailable'
    | 'security_update_required'
    | 'unavailable'

/**
 * Android 生体認証の構造化エラーコード
 */
export type BiometricAuthErrorCode
  = | 'USER_CANCELED'
    | 'NEGATIVE_BUTTON'
    | 'LOCKOUT'
    | 'LOCKOUT_PERMANENT'
    | 'NOT_ENROLLED'
    | 'NO_HARDWARE'
    | 'HW_UNAVAILABLE'
    | 'SECURITY_UPDATE_REQUIRED'
    | 'UNAVAILABLE'
    | 'NOT_ENABLED'
    | 'BUSY'
    | 'ACTIVITY_UNAVAILABLE'
    | 'UNKNOWN'

const KNOWN_ERROR_CODES = new Set<BiometricAuthErrorCode>([
  'USER_CANCELED',
  'NEGATIVE_BUTTON',
  'LOCKOUT',
  'LOCKOUT_PERMANENT',
  'NOT_ENROLLED',
  'NO_HARDWARE',
  'HW_UNAVAILABLE',
  'SECURITY_UPDATE_REQUIRED',
  'UNAVAILABLE',
  'NOT_ENABLED',
  'BUSY',
  'ACTIVITY_UNAVAILABLE',
  'UNKNOWN',
])

// 文字列メッセージからのフォールバック抽出時に短いコード（例: LOCKOUT / UNAVAILABLE）が
// 長いコード（例: LOCKOUT_PERMANENT / ACTIVITY_UNAVAILABLE）を誤って先に奪わないよう文字長降順で評価する
const ERROR_CODE_MATCHERS: Array<{ code: BiometricAuthErrorCode, pattern: RegExp }> = Array.from(KNOWN_ERROR_CODES)
  .filter(code => code !== 'UNKNOWN')
  .sort((a, b) => b.length - a.length)
  .map(code => ({
    code,
    pattern: new RegExp(`(?:^|[^A-Z0-9_])${code}(?:$|[^A-Z0-9_])`),
  }))

const KNOWN_AVAILABILITY_STATUSES = new Set<AndroidBiometricAvailabilityStatus>([
  'available',
  'not_enrolled',
  'no_hardware',
  'hw_unavailable',
  'security_update_required',
  'unavailable',
])

/**
 * BiometricPrompt に渡すローカライズ文言オプション
 */
export interface BiometricPromptOptions {
  title?: string
  subtitle?: string
  negativeButtonText?: string
}

/**
 * Android 生体認証のステータス取得結果
 */
export interface AndroidBiometricStatusResult {
  available: boolean
  status: AndroidBiometricAvailabilityStatus
  enabled: boolean
  autoDisabled: boolean
  platform: string
}

/**
 * Android 生体認証の有効化・認証実行結果（フェイルクローズ判別共用体）
 */
export type BiometricAuthActionResult
  = | { ok: true }
    | {
      ok: false
      errorCode: BiometricAuthErrorCode
      isCancel: boolean
      autoDisabled: boolean
    }

/**
 * Capacitor ネイティブプラグインのインターフェース定義
 */
export interface BiometricAuthPluginInterface {
  getStatus(): Promise<{
    available?: unknown
    status?: unknown
    enabled?: unknown
    autoDisabled?: unknown
    platform?: unknown
  }>
  enable(options?: BiometricPromptOptions): Promise<{ enabled?: unknown }>
  authenticate(options?: BiometricPromptOptions): Promise<{ authenticated?: unknown }>
  disable(): Promise<{ enabled?: unknown }>
}

export const BiometricAuthPlugin = registerPlugin<BiometricAuthPluginInterface>('BiometricAuth')

/**
 * 現在の実行環境が Android ネイティブ生体認証の対象か判定
 */
export function isAndroidBiometricSupportedPlatform(): boolean {
  return isAndroidNativeApp()
}

/**
 * エラーコードがユーザーキャンセル系（エラー表示・PIN試行回数加算を行わない対象）か判定
 */
export function isCancelBiometricError(code: BiometricAuthErrorCode): boolean {
  return code === 'USER_CANCELED' || code === 'NEGATIVE_BUTTON'
}

function normalizeAvailabilityStatus(raw: unknown): AndroidBiometricAvailabilityStatus {
  if (typeof raw === 'string' && KNOWN_AVAILABILITY_STATUSES.has(raw as AndroidBiometricAvailabilityStatus)) {
    return raw as AndroidBiometricAvailabilityStatus
  }
  return 'unavailable'
}

/**
 * Capacitor プラグイン例外から安全な構造化エラーコードを抽出する
 */
export function extractBiometricErrorCode(error: unknown): BiometricAuthErrorCode {
  if (error && typeof error === 'object') {
    const errObj = error as { code?: unknown, data?: unknown, message?: unknown }
    if (typeof errObj.code === 'string') {
      const normalized = errObj.code.trim().toUpperCase() as BiometricAuthErrorCode
      if (KNOWN_ERROR_CODES.has(normalized)) {
        return normalized
      }
    }
    if (errObj.data && typeof errObj.data === 'object') {
      const dataCode = (errObj.data as { errorCode?: unknown }).errorCode
      if (typeof dataCode === 'string') {
        const normalized = dataCode.trim().toUpperCase() as BiometricAuthErrorCode
        if (KNOWN_ERROR_CODES.has(normalized)) {
          return normalized
        }
      }
    }
    if (typeof errObj.message === 'string') {
      const upper = errObj.message.toUpperCase()
      for (const { code, pattern } of ERROR_CODE_MATCHERS) {
        if (pattern.test(upper)) {
          return code
        }
      }
    }
  }
  return 'UNKNOWN'
}

function extractAutoDisabledFlag(error: unknown, errorCode: BiometricAuthErrorCode): boolean {
  if (error && typeof error === 'object') {
    const errObj = error as { data?: unknown }
    if (errObj.data && typeof errObj.data === 'object') {
      const flag = (errObj.data as { autoDisabled?: unknown }).autoDisabled
      if (typeof flag === 'boolean') {
        return flag
      }
    }
  }
  return errorCode === 'NOT_ENROLLED' || errorCode === 'NO_HARDWARE'
}

/**
 * Android 端末の生体認証利用可否・登録状態を取得する
 */
export async function getAndroidBiometricStatus(
  plugin: BiometricAuthPluginInterface = BiometricAuthPlugin,
): Promise<AndroidBiometricStatusResult> {
  if (!isAndroidBiometricSupportedPlatform()) {
    return {
      available: false,
      status: 'unavailable',
      enabled: false,
      autoDisabled: false,
      platform: 'web',
    }
  }

  try {
    const raw = await plugin.getStatus()
    const rawStatus = raw?.status
    const isKnownStatus = typeof rawStatus === 'string' && KNOWN_AVAILABILITY_STATUSES.has(rawStatus as AndroidBiometricAvailabilityStatus)
    const status = normalizeAvailabilityStatus(rawStatus)
    const available = isKnownStatus && raw?.available === true && status === 'available'
    // 一時的なセンサー利用不可（hw_unavailable 等）時にも設定画面から手動 OFF できるよう登録状態は保持する。
    // 不明ステータス（破損レスポンス）時のみ安全側で false とする。
    const enabled = isKnownStatus && raw?.enabled === true
    const autoDisabled = raw?.autoDisabled === true
    return {
      available,
      status,
      enabled,
      autoDisabled,
      platform: typeof raw?.platform === 'string' ? raw.platform : 'android',
    }
  }
  catch {
    return {
      available: false,
      status: 'unavailable',
      enabled: false,
      autoDisabled: false,
      platform: 'android',
    }
  }
}

/**
 * Android ネイティブ生体認証の本人確認を実行し、成功時のみ有効化する
 */
export async function enableAndroidBiometric(
  options: BiometricPromptOptions = {},
  plugin: BiometricAuthPluginInterface = BiometricAuthPlugin,
): Promise<BiometricAuthActionResult> {
  if (!isAndroidBiometricSupportedPlatform()) {
    return {
      ok: false,
      errorCode: 'UNAVAILABLE',
      isCancel: false,
      autoDisabled: false,
    }
  }

  try {
    const result = await plugin.enable(options)
    if (result?.enabled === true) {
      return { ok: true }
    }
    return {
      ok: false,
      errorCode: 'UNKNOWN',
      isCancel: false,
      autoDisabled: false,
    }
  }
  catch (error) {
    const errorCode = extractBiometricErrorCode(error)
    return {
      ok: false,
      errorCode,
      isCancel: isCancelBiometricError(errorCode),
      autoDisabled: extractAutoDisabledFlag(error, errorCode),
    }
  }
}

/**
 * Android ネイティブ生体認証でロック解除用の本人確認を実行する
 */
export async function authenticateAndroidBiometric(
  options: BiometricPromptOptions = {},
  plugin: BiometricAuthPluginInterface = BiometricAuthPlugin,
): Promise<BiometricAuthActionResult> {
  if (!isAndroidBiometricSupportedPlatform()) {
    return {
      ok: false,
      errorCode: 'UNAVAILABLE',
      isCancel: false,
      autoDisabled: false,
    }
  }

  try {
    const result = await plugin.authenticate(options)
    if (result?.authenticated === true) {
      return { ok: true }
    }
    return {
      ok: false,
      errorCode: 'UNKNOWN',
      isCancel: false,
      autoDisabled: false,
    }
  }
  catch (error) {
    const errorCode = extractBiometricErrorCode(error)
    return {
      ok: false,
      errorCode,
      isCancel: isCancelBiometricError(errorCode),
      autoDisabled: extractAutoDisabledFlag(error, errorCode),
    }
  }
}

/**
 * Android ネイティブ側の生体認証登録フラグを無効化する
 */
export async function disableAndroidBiometric(
  plugin: BiometricAuthPluginInterface = BiometricAuthPlugin,
): Promise<void> {
  if (!isAndroidBiometricSupportedPlatform()) {
    return
  }

  try {
    await plugin.disable()
  }
  catch (error) {
    console.error('Android生体認証の無効化に失敗しました:', error)
  }
}
