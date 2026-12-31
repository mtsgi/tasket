import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useLockStore } from '~/stores/lock'
import { getAppSettings, saveAppSettings } from '~/utils/db'
import type { AndroidBiometricStatusResult, BiometricAuthActionResult } from '~/utils/biometricAuth'

const mockIsAndroidPlatform = vi.fn(() => false)
const mockGetAndroidStatus = vi.fn<() => Promise<AndroidBiometricStatusResult>>()
const mockEnableAndroid = vi.fn<() => Promise<BiometricAuthActionResult>>()
const mockDisableAndroid = vi.fn<() => Promise<void>>()

vi.mock('~/utils/biometricAuth', () => ({
  isAndroidBiometricSupportedPlatform: () => mockIsAndroidPlatform(),
  getAndroidBiometricStatus: () => mockGetAndroidStatus(),
  enableAndroidBiometric: () => mockEnableAndroid(),
  disableAndroidBiometric: () => mockDisableAndroid(),
}))

describe('useLockStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    mockIsAndroidPlatform.mockReturnValue(false)
    mockGetAndroidStatus.mockResolvedValue({
      available: false,
      status: 'unavailable',
      enabled: false,
      autoDisabled: false,
      platform: 'web',
    })
    mockEnableAndroid.mockResolvedValue({ ok: true })
    mockDisableAndroid.mockResolvedValue(undefined)
  })

  it('Android版とWeb/PWA版の生体認証設定を分離して管理する', async () => {
    mockIsAndroidPlatform.mockReturnValue(true)
    mockGetAndroidStatus.mockResolvedValue({
      available: true,
      status: 'available',
      enabled: true,
      autoDisabled: false,
      platform: 'android',
    })
    vi.mocked(getAppSettings).mockResolvedValue({
      id: 'app-settings',
      hasSeenTutorial: true,
      lockEnabled: true,
      pinHash: 'dummy-hash',
      biometricEnabled: false,
      biometricCredentialId: null,
      maxAttempts: 5,
      lockTimeout: 0,
      darkMode: false,
      darkModeSync: false,
      backgroundImage: 'none',
      dateChangeLine: 0,
      language: 'ja',
      calendarDisplay: { showExpense: true, showIncome: true, showMainTask: true, showTaskCount: true },
      updated_at: new Date(),
    })

    const lockStore = useLockStore()
    await lockStore.loadSettings()

    // Android側の有効状態のみtrueとなり、IndexedDBのWebAuthn設定は汚染されない
    expect(lockStore.androidBiometricEnabled).toBe(true)
    expect(lockStore.biometricEnabled).toBe(false)
    expect(lockStore.biometricCredentialId).toBeNull()
    expect(lockStore.isBiometricEnabledForCurrentPlatform).toBe(true)
  })

  it('Android版でPIN未設定（ロック無効）の状態で孤立したネイティブ登録フラグがあれば自動クリアする', async () => {
    mockIsAndroidPlatform.mockReturnValue(true)
    mockGetAndroidStatus.mockResolvedValue({
      available: true,
      status: 'available',
      enabled: false,
      autoDisabled: false,
      platform: 'android',
    })
    vi.mocked(getAppSettings).mockResolvedValue({
      id: 'app-settings',
      hasSeenTutorial: true,
      lockEnabled: false,
      pinHash: null,
      biometricEnabled: false,
      biometricCredentialId: null,
      maxAttempts: 5,
      lockTimeout: 0,
      darkMode: false,
      darkModeSync: false,
      backgroundImage: 'none',
      dateChangeLine: 0,
      language: 'ja',
      calendarDisplay: { showExpense: true, showIncome: true, showMainTask: true, showTaskCount: true },
      updated_at: new Date(),
    })

    const lockStore = useLockStore()
    await lockStore.loadSettings()

    expect(mockDisableAndroid).toHaveBeenCalled()
    expect(lockStore.androidBiometricEnabled).toBe(false)
  })

  it('enableAndroidBiometric はPIN未設定または認証失敗時に有効化しない', async () => {
    mockIsAndroidPlatform.mockReturnValue(true)
    const lockStore = useLockStore()

    // PIN未設定ならプラグイン自体を呼ばず拒否
    const unconfigured = await lockStore.enableAndroidBiometric()
    expect(unconfigured.ok).toBe(false)
    expect(mockEnableAndroid).not.toHaveBeenCalled()
    expect(lockStore.androidBiometricEnabled).toBe(false)

    // PIN設定済みでもキャンセルされたら有効化しない
    lockStore.enabled = true
    lockStore.pinHash = 'hash'
    mockEnableAndroid.mockResolvedValueOnce({
      ok: false,
      errorCode: 'USER_CANCELED',
      isCancel: true,
      autoDisabled: false,
    })
    const canceled = await lockStore.enableAndroidBiometric()
    expect(canceled.ok).toBe(false)
    expect(lockStore.androidBiometricEnabled).toBe(false)

    // 認証成功時のみ有効化し、IndexedDBへは書き込まない
    mockEnableAndroid.mockResolvedValueOnce({ ok: true })
    const succeeded = await lockStore.enableAndroidBiometric()
    expect(succeeded.ok).toBe(true)
    expect(lockStore.androidBiometricEnabled).toBe(true)
    expect(saveAppSettings).not.toHaveBeenCalled()
  })

  it('resetPin はWebAuthn設定とAndroidネイティブ生体認証の双方をクリアする', async () => {
    mockIsAndroidPlatform.mockReturnValue(true)
    const lockStore = useLockStore()
    lockStore.enabled = true
    lockStore.pinHash = 'hash'
    lockStore.biometricEnabled = true
    lockStore.biometricCredentialId = 'cred-id'
    lockStore.androidBiometricEnabled = true

    await lockStore.resetPin()

    expect(lockStore.enabled).toBe(false)
    expect(lockStore.pinHash).toBeNull()
    expect(lockStore.biometricEnabled).toBe(false)
    expect(lockStore.biometricCredentialId).toBeNull()
    expect(lockStore.androidBiometricEnabled).toBe(false)
    expect(saveAppSettings).toHaveBeenCalledWith(expect.objectContaining({
      lockEnabled: false,
      pinHash: null,
      biometricEnabled: false,
      biometricCredentialId: null,
    }))
    expect(mockDisableAndroid).toHaveBeenCalledOnce()
  })

  it('syncBiometricDisabledAfterRestore はWebAuthn・Android双方の生体認証状態を無効化する', async () => {
    mockIsAndroidPlatform.mockReturnValue(true)
    const lockStore = useLockStore()
    lockStore.biometricEnabled = true
    lockStore.biometricCredentialId = 'cred-id'
    lockStore.androidBiometricEnabled = true

    await lockStore.syncBiometricDisabledAfterRestore()

    expect(lockStore.biometricEnabled).toBe(false)
    expect(lockStore.biometricCredentialId).toBeNull()
    expect(lockStore.androidBiometricEnabled).toBe(false)
    expect(mockDisableAndroid).toHaveBeenCalledOnce()
  })
})
