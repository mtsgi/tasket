/**
 * Piniaストア: アプリロック管理
 * PINコード認証と生体認証によるアプリのロック機能を管理します。
 */
import { defineStore } from 'pinia'
import { getAppSettings, saveAppSettings } from '~/utils/db'
import {
  disableAndroidBiometric as disableNativeAndroidBiometric,
  enableAndroidBiometric as enableNativeAndroidBiometric,
  getAndroidBiometricStatus,
  isAndroidBiometricSupportedPlatform,
  type AndroidBiometricStatusResult,
  type BiometricAuthActionResult,
  type BiometricPromptOptions,
} from '~/utils/biometricAuth'

/**
 * PINコードをSHA-256でハッシュ化
 */
async function hashPin(pin: string): Promise<string> {
  const encoder = new TextEncoder()
  const data = encoder.encode(pin)
  const hashBuffer = await crypto.subtle.digest('SHA-256', data)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('')
}

export interface LockSettings {
  enabled: boolean // ロック機能の有効/無効
  pinHash: string | null // PINコードのハッシュ値
  biometricEnabled: boolean // 生体認証の有効/無効（Web/PWA WebAuthn用）
  biometricCredentialId: string | null // 生体認証のクレデンシャルID（Web/PWA WebAuthn用・Base64エンコード）
  maxAttempts: number // 最大試行回数
  lockTimeout: number // ロック解除後の再ロックタイムアウト（ミリ秒、0の場合は無効）
}

export const useLockStore = defineStore('lock', {
  /**
   * ストアの状態
   */
  state: () => ({
    // ロック設定（IndexedDB永続化対象）
    enabled: false,
    pinHash: null as string | null,
    biometricEnabled: false,
    biometricCredentialId: null as string | null,
    maxAttempts: 5,
    lockTimeout: 0, // デフォルトは即座にロック

    // Androidネイティブ生体認証の実行時状態（ネイティブSharedPreferencesと同期、IndexedDBには保存しない）
    androidBiometricEnabled: false,
    androidBiometricStatus: {
      available: false,
      status: 'unavailable',
      enabled: false,
      autoDisabled: false,
      platform: 'web',
    } as AndroidBiometricStatusResult,

    // 実行時状態
    isLocked: true, // ロック状態（初期状態はロック）
    failedAttempts: 0, // 認証失敗回数
    lastUnlockTime: null as number | null, // 最後にロック解除した時刻
  }),

  /**
   * ゲッター
   */
  getters: {
    /**
     * ロック機能が有効かつPINが設定されているか
     */
    isLockConfigured(): boolean {
      return this.enabled && this.pinHash !== null
    },

    /**
     * 現在の実行環境（Androidネイティブ / Web）で生体認証が有効か
     */
    isBiometricEnabledForCurrentPlatform(): boolean {
      return isAndroidBiometricSupportedPlatform()
        ? this.androidBiometricEnabled
        : this.biometricEnabled
    },

    /**
     * 認証試行が残っているか
     */
    canAttempt(): boolean {
      return this.failedAttempts < this.maxAttempts
    },

    /**
     * ロックが必要か（タイムアウトをチェック）
     */
    shouldBeLocked(): boolean {
      if (!this.isLockConfigured) return false
      if (this.isLocked) return true

      // タイムアウトが設定されている場合
      if (this.lockTimeout > 0 && this.lastUnlockTime !== null) {
        const elapsed = Date.now() - this.lastUnlockTime
        return elapsed >= this.lockTimeout
      }

      return false
    },
  },

  /**
   * アクション
   */
  actions: {
    /**
     * Androidネイティブの生体認証ステータスを端末から再取得して同期する
     */
    async refreshAndroidBiometricStatus(): Promise<AndroidBiometricStatusResult> {
      const status = await getAndroidBiometricStatus()
      if (!this.isLockConfigured && status.enabled) {
        await disableNativeAndroidBiometric()
        const normalized: AndroidBiometricStatusResult = {
          ...status,
          enabled: false,
        }
        this.androidBiometricStatus = normalized
        this.androidBiometricEnabled = false
        return normalized
      }
      this.androidBiometricStatus = status
      this.androidBiometricEnabled = this.isLockConfigured && status.available && status.enabled
      return status
    },

    /**
     * 設定をIndexedDBから読み込む
     */
    async loadSettings() {
      try {
        const settings = await getAppSettings()
        if (settings) {
          this.enabled = settings.lockEnabled ?? false
          this.pinHash = settings.pinHash ?? null
          this.biometricEnabled = settings.biometricEnabled ?? false
          this.biometricCredentialId = settings.biometricCredentialId ?? null
          this.maxAttempts = settings.maxAttempts ?? 5
          this.lockTimeout = settings.lockTimeout ?? 0

          // ロック機能が有効な場合は初期状態をロックにする
          this.isLocked = this.isLockConfigured
        }

        if (isAndroidBiometricSupportedPlatform()) {
          if (!this.isLockConfigured) {
            await disableNativeAndroidBiometric()
            this.androidBiometricEnabled = false
          }
          await this.refreshAndroidBiometricStatus()
        }
      }
      catch (e) {
        console.error('ロック設定の読み込みに失敗しました:', e)
      }
    },

    /**
     * 設定をIndexedDBに保存
     */
    async saveSettings() {
      try {
        // 既存の設定を取得
        const existingSettings = await getAppSettings()

        // ロック設定のみ更新（reactive proxyを plain objectに変換）
        const settingsToSave = {
          ...(existingSettings || {
            id: 'app-settings',
            hasSeenTutorial: false,
            darkMode: false,
            darkModeSync: true,
            backgroundImage: 'none',
            dateChangeLine: 0,
            language: 'ja' as const,
            calendarDisplay: {
              showExpense: true,
              showIncome: true,
              showMainTask: true,
              showTaskCount: true,
            },
          }),
          lockEnabled: this.enabled,
          pinHash: this.pinHash,
          biometricEnabled: this.biometricEnabled,
          biometricCredentialId: this.biometricCredentialId,
          maxAttempts: this.maxAttempts,
          lockTimeout: this.lockTimeout,
          updated_at: new Date(),
        }

        // calendarDisplayがreactive proxyの場合は plain objectに変換
        if (settingsToSave.calendarDisplay && typeof settingsToSave.calendarDisplay === 'object') {
          settingsToSave.calendarDisplay = { ...settingsToSave.calendarDisplay }
        }

        await saveAppSettings(settingsToSave)
      }
      catch (e) {
        console.error('ロック設定の保存に失敗しました:', e)
      }
    },

    /**
     * PINコードを設定
     * @param pin - 設定するPINコード
     */
    async setPin(pin: string): Promise<void> {
      if (!pin || pin.length < 4) {
        throw new Error('PINコードは4桁以上である必要があります')
      }

      this.pinHash = await hashPin(pin)
      await this.saveSettings()
    },

    /**
     * PINコードを検証
     * @param pin - 検証するPINコード
     * @returns 検証結果
     */
    async verifyPin(pin: string): Promise<boolean> {
      if (!this.pinHash) return false

      const inputHash = await hashPin(pin)
      const isValid = inputHash === this.pinHash

      if (isValid) {
        this.failedAttempts = 0
        this.unlock()
        return true
      }
      else {
        this.failedAttempts++
        return false
      }
    },

    /**
     * ロックを解除
     */
    unlock() {
      this.isLocked = false
      this.failedAttempts = 0
      this.lastUnlockTime = Date.now()
    },

    /**
     * ロックする
     */
    lock() {
      if (this.isLockConfigured) {
        this.isLocked = true
        this.failedAttempts = 0
      }
    },

    /**
     * ロック機能を有効化
     */
    async enableLock() {
      this.enabled = true
      await this.saveSettings()
      this.lock()
    },

    /**
     * ロック機能を無効化
     */
    async disableLock() {
      this.enabled = false
      this.isLocked = false
      await this.saveSettings()
    },

    /**
     * 生体認証の有効/無効を切り替え
     */
    async toggleBiometric(enabled: boolean) {
      this.biometricEnabled = enabled
      await this.saveSettings()
    },

    /**
     * 生体認証のクレデンシャルIDを保存
     */
    async setBiometricCredential(credentialId: string) {
      this.biometricCredentialId = credentialId
      await this.saveSettings()
    },

    /**
     * 生体認証の登録を解除（Web/PWA WebAuthn用）
     */
    async clearBiometricCredential() {
      this.biometricCredentialId = null
      this.biometricEnabled = false
      await this.saveSettings()
    },

    /**
     * Androidネイティブ生体認証を有効化（本人認証成功時のみ有効化）
     */
    async enableAndroidBiometric(options: BiometricPromptOptions = {}): Promise<BiometricAuthActionResult> {
      if (!this.isLockConfigured) {
        return {
          ok: false,
          errorCode: 'UNAVAILABLE',
          isCancel: false,
          autoDisabled: false,
        }
      }

      const result = await enableNativeAndroidBiometric(options)
      if (result.ok) {
        this.androidBiometricEnabled = true
        this.androidBiometricStatus = {
          available: true,
          status: 'available',
          enabled: true,
          autoDisabled: false,
          platform: 'android',
        }
      }
      else {
        this.androidBiometricEnabled = false
        if (result.autoDisabled) {
          this.androidBiometricStatus = {
            ...this.androidBiometricStatus,
            available: false,
            enabled: false,
            autoDisabled: true,
          }
        }
      }
      return result
    },

    /**
     * Androidネイティブ生体認証を無効化
     */
    async disableAndroidBiometric(): Promise<void> {
      this.androidBiometricEnabled = false
      this.androidBiometricStatus = {
        ...this.androidBiometricStatus,
        enabled: false,
        autoDisabled: false,
      }
      await disableNativeAndroidBiometric()
    },

    /**
     * バックアップ復元後に同一端末を含めて生体認証状態を常に無効化へ同期する
     */
    async syncBiometricDisabledAfterRestore(): Promise<void> {
      this.biometricEnabled = false
      this.biometricCredentialId = null
      await this.disableAndroidBiometric()
    },

    /**
     * PINコードをリセット（ロック機能と生体認証をすべて無効化）
     */
    async resetPin() {
      this.pinHash = null
      this.enabled = false
      this.biometricEnabled = false
      this.biometricCredentialId = null
      this.isLocked = false
      this.failedAttempts = 0
      await this.saveSettings()
      await this.disableAndroidBiometric()
    },

    /**
     * タイムアウトチェック（定期的に呼び出す）
     */
    checkTimeout() {
      if (this.shouldBeLocked && !this.isLocked) {
        this.lock()
      }
    },
  },
})
