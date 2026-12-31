import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  authenticateAndroidBiometric,
  disableAndroidBiometric,
  enableAndroidBiometric,
  extractBiometricErrorCode,
  getAndroidBiometricStatus,
  isCancelBiometricError,
  type BiometricAuthPluginInterface,
} from '~/utils/biometricAuth'

const mockIsAndroidNativeApp = vi.fn(() => true)

vi.mock('~/utils/healthConnect', () => ({
  isAndroidNativeApp: () => mockIsAndroidNativeApp(),
}))

function createMockPlugin(overrides: Partial<BiometricAuthPluginInterface> = {}): BiometricAuthPluginInterface {
  return {
    getStatus: vi.fn().mockResolvedValue({
      available: true,
      status: 'available',
      enabled: false,
      autoDisabled: false,
      platform: 'android',
    }),
    enable: vi.fn().mockResolvedValue({ enabled: true }),
    authenticate: vi.fn().mockResolvedValue({ authenticated: true }),
    disable: vi.fn().mockResolvedValue({ enabled: false }),
    ...overrides,
  }
}

describe('app/utils/biometricAuth', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockIsAndroidNativeApp.mockReturnValue(true)
  })

  it('非Android環境ではネイティブプラグインを呼ばず利用不可を返す', async () => {
    mockIsAndroidNativeApp.mockReturnValue(false)
    const plugin = createMockPlugin()

    expect(await getAndroidBiometricStatus(plugin)).toEqual({
      available: false,
      status: 'unavailable',
      enabled: false,
      autoDisabled: false,
      platform: 'web',
    })
    expect(await enableAndroidBiometric({}, plugin)).toEqual({
      ok: false,
      errorCode: 'UNAVAILABLE',
      isCancel: false,
      autoDisabled: false,
    })
    expect(await authenticateAndroidBiometric({}, plugin)).toEqual({
      ok: false,
      errorCode: 'UNAVAILABLE',
      isCancel: false,
      autoDisabled: false,
    })
    await disableAndroidBiometric(plugin)

    expect(plugin.getStatus).not.toHaveBeenCalled()
    expect(plugin.enable).not.toHaveBeenCalled()
    expect(plugin.authenticate).not.toHaveBeenCalled()
    expect(plugin.disable).not.toHaveBeenCalled()
  })

  it('getAndroidBiometricStatus は不明なステータスや例外時に安全側（available: false, enabled: false）を返す', async () => {
    const unknownPlugin = createMockPlugin({
      getStatus: vi.fn().mockResolvedValue({
        available: true,
        status: 'unexpected_status',
        enabled: true,
      }),
    })
    expect(await getAndroidBiometricStatus(unknownPlugin)).toEqual({
      available: false,
      status: 'unavailable',
      enabled: false,
      autoDisabled: false,
      platform: 'android',
    })

    const throwingPlugin = createMockPlugin({
      getStatus: vi.fn().mockRejectedValue(new Error('bridge error')),
    })
    expect(await getAndroidBiometricStatus(throwingPlugin)).toEqual({
      available: false,
      status: 'unavailable',
      enabled: false,
      autoDisabled: false,
      platform: 'android',
    })
  })

  it('enableAndroidBiometric は enabled: true のみ成功扱いとし、不正応答は失敗とする', async () => {
    const okPlugin = createMockPlugin({ enable: vi.fn().mockResolvedValue({ enabled: true }) })
    expect(await enableAndroidBiometric({ title: 'Tasket' }, okPlugin)).toEqual({ ok: true })

    const invalidPlugin = createMockPlugin({ enable: vi.fn().mockResolvedValue({ enabled: false }) })
    expect(await enableAndroidBiometric({}, invalidPlugin)).toEqual({
      ok: false,
      errorCode: 'UNKNOWN',
      isCancel: false,
      autoDisabled: false,
    })
  })

  it('authenticateAndroidBiometric は authenticated: true のみ成功扱いとし、キャンセル・ロックアウト・未登録を分類する', async () => {
    const okPlugin = createMockPlugin()
    expect(await authenticateAndroidBiometric({}, okPlugin)).toEqual({ ok: true })

    const cancelPlugin = createMockPlugin({
      authenticate: vi.fn().mockRejectedValue({ code: 'NEGATIVE_BUTTON', data: { autoDisabled: false } }),
    })
    expect(await authenticateAndroidBiometric({}, cancelPlugin)).toEqual({
      ok: false,
      errorCode: 'NEGATIVE_BUTTON',
      isCancel: true,
      autoDisabled: false,
    })

    const lockoutPlugin = createMockPlugin({
      authenticate: vi.fn().mockRejectedValue({ code: 'LOCKOUT', data: { autoDisabled: false } }),
    })
    expect(await authenticateAndroidBiometric({}, lockoutPlugin)).toEqual({
      ok: false,
      errorCode: 'LOCKOUT',
      isCancel: false,
      autoDisabled: false,
    })

    const notEnrolledPlugin = createMockPlugin({
      authenticate: vi.fn().mockRejectedValue({ code: 'NOT_ENROLLED', data: { autoDisabled: true } }),
    })
    expect(await authenticateAndroidBiometric({}, notEnrolledPlugin)).toEqual({
      ok: false,
      errorCode: 'NOT_ENROLLED',
      isCancel: false,
      autoDisabled: true,
    })

    const invalidRespPlugin = createMockPlugin({
      authenticate: vi.fn().mockResolvedValue({}),
    })
    expect(await authenticateAndroidBiometric({}, invalidRespPlugin)).toEqual({
      ok: false,
      errorCode: 'UNKNOWN',
      isCancel: false,
      autoDisabled: false,
    })
  })

  it('getAndroidBiometricStatus は一時的なセンサー利用不可（hw_unavailable 等）時も登録状態 enabled を保持する', async () => {
    const hwUnavailablePlugin = createMockPlugin({
      getStatus: vi.fn().mockResolvedValue({
        available: false,
        status: 'hw_unavailable',
        enabled: true,
        autoDisabled: false,
        platform: 'android',
      }),
    })
    expect(await getAndroidBiometricStatus(hwUnavailablePlugin)).toEqual({
      available: false,
      status: 'hw_unavailable',
      enabled: true,
      autoDisabled: false,
      platform: 'android',
    })
  })

  it('extractBiometricErrorCode と isCancelBiometricError が各種エラー形式を安全に判定する', () => {
    expect(extractBiometricErrorCode({ code: 'user_canceled' })).toBe('USER_CANCELED')
    expect(extractBiometricErrorCode({ data: { errorCode: 'LOCKOUT_PERMANENT' } })).toBe('LOCKOUT_PERMANENT')
    expect(extractBiometricErrorCode(new Error('Biometric failed: NOT_ENROLLED'))).toBe('NOT_ENROLLED')
    // 短いコード（LOCKOUT / UNAVAILABLE）より長いコードが優先一致すること
    expect(extractBiometricErrorCode(new Error('Biometric failed: LOCKOUT_PERMANENT'))).toBe('LOCKOUT_PERMANENT')
    expect(extractBiometricErrorCode(new Error('Biometric failed: ACTIVITY_UNAVAILABLE'))).toBe('ACTIVITY_UNAVAILABLE')
    expect(extractBiometricErrorCode(new Error('Biometric failed: HW_UNAVAILABLE'))).toBe('HW_UNAVAILABLE')
    expect(extractBiometricErrorCode(new Error('Biometric failed: LOCKOUT'))).toBe('LOCKOUT')
    expect(extractBiometricErrorCode(new Error('Biometric failed: UNAVAILABLE'))).toBe('UNAVAILABLE')
    expect(extractBiometricErrorCode(null)).toBe('UNKNOWN')

    expect(isCancelBiometricError('USER_CANCELED')).toBe(true)
    expect(isCancelBiometricError('NEGATIVE_BUTTON')).toBe(true)
    expect(isCancelBiometricError('LOCKOUT')).toBe(false)
    expect(isCancelBiometricError('NOT_ENROLLED')).toBe(false)
  })
})
