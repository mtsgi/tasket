import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import LockScreen from '~/components/shared/LockScreen.vue'
import { useLockStore } from '~/stores/lock'
import type { AndroidBiometricStatusResult, BiometricAuthActionResult } from '~/utils/biometricAuth'

const mockIsAndroidPlatform = vi.fn(() => true)
const mockGetAndroidStatus = vi.fn<() => Promise<AndroidBiometricStatusResult>>()
const mockAuthenticateAndroid = vi.fn<() => Promise<BiometricAuthActionResult>>()
const mockDisableAndroid = vi.fn<() => Promise<void>>()

vi.mock('~/utils/biometricAuth', () => ({
  isAndroidBiometricSupportedPlatform: () => mockIsAndroidPlatform(),
  getAndroidBiometricStatus: () => mockGetAndroidStatus(),
  enableAndroidBiometric: vi.fn().mockResolvedValue({ ok: true }),
  authenticateAndroidBiometric: () => mockAuthenticateAndroid(),
  disableAndroidBiometric: () => mockDisableAndroid(),
}))

function stubOptions() {
  return {
    global: {
      stubs: {
        Icon: true,
        PinInput: {
          props: ['disabled', 'error'],
          emits: ['complete'],
          template: '<div data-testid="pin-input-stub" :data-disabled="String(disabled)" :data-error="String(error)" />',
        },
        UiButton: {
          props: ['disabled', 'variant'],
          emits: ['click'],
          template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
        },
      },
    },
  }
}

describe('LockScreen.vue biometric authentication', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockIsAndroidPlatform.mockReturnValue(true)
    mockGetAndroidStatus.mockResolvedValue({
      available: true,
      status: 'available',
      enabled: true,
      autoDisabled: false,
      platform: 'android',
    })
    mockAuthenticateAndroid.mockResolvedValue({ ok: true })
    mockDisableAndroid.mockResolvedValue(undefined)
  })

  it('Android版で生体認証有効時はマウント時に1回自動起動し、成功時にロック解除する', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'
    lockStore.isLocked = true

    const wrapper = await mountSuspended(LockScreen, stubOptions())
    await flushPromises()

    expect(mockAuthenticateAndroid).toHaveBeenCalledTimes(1)
    expect(lockStore.isLocked).toBe(false)

    wrapper.unmount()
  })

  it('Android版でキャンセル・NegativeButton時はエラー表示せずPIN試行回数も加算しない（ボタンで再試行可能）', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'
    lockStore.isLocked = true

    mockAuthenticateAndroid
      .mockResolvedValueOnce({
        ok: false,
        errorCode: 'NEGATIVE_BUTTON',
        isCancel: true,
        autoDisabled: false,
      })
      .mockResolvedValueOnce({ ok: true })

    const wrapper = await mountSuspended(LockScreen, stubOptions())
    await flushPromises()

    expect(mockAuthenticateAndroid).toHaveBeenCalledTimes(1)
    expect(lockStore.isLocked).toBe(true)
    expect(lockStore.failedAttempts).toBe(0)
    expect(wrapper.find('.lock-screen__error').exists()).toBe(false)
    expect(wrapper.find('[data-testid="pin-input-stub"]').attributes('data-disabled')).toBe('false')
    expect(wrapper.find('[data-testid="pin-input-stub"]').attributes('data-error')).toBe('false')

    // 生体認証ボタンから手動再試行で解除できる
    const button = wrapper.find('[data-testid="biometric-unlock-button"]')
    expect(button.exists()).toBe(true)
    await button.trigger('click')
    await flushPromises()

    expect(mockAuthenticateAndroid).toHaveBeenCalledTimes(2)
    expect(lockStore.isLocked).toBe(false)

    wrapper.unmount()
  })

  it('Android版でACTIVITY_UNAVAILABLE時はエラー表示せず静かにPIN入力へフォールバックする', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'
    lockStore.isLocked = true

    mockAuthenticateAndroid.mockResolvedValueOnce({
      ok: false,
      errorCode: 'ACTIVITY_UNAVAILABLE',
      isCancel: false,
      autoDisabled: false,
    })

    const wrapper = await mountSuspended(LockScreen, stubOptions())
    await flushPromises()

    expect(lockStore.isLocked).toBe(true)
    expect(wrapper.find('.lock-screen__error').exists()).toBe(false)
    expect(wrapper.find('[data-testid="pin-input-stub"]').attributes('data-disabled')).toBe('false')
    expect(wrapper.find('[data-testid="pin-input-stub"]').attributes('data-error')).toBe('false')

    wrapper.unmount()
  })

  it('Android版でロックアウト時は専用エラーを表示しつつPinInputのerror演出を発火させずPIN入力可能とする', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'
    lockStore.isLocked = true

    mockAuthenticateAndroid.mockResolvedValueOnce({
      ok: false,
      errorCode: 'LOCKOUT',
      isCancel: false,
      autoDisabled: false,
    })

    const wrapper = await mountSuspended(LockScreen, stubOptions())
    await flushPromises()

    expect(lockStore.isLocked).toBe(true)
    expect(lockStore.failedAttempts).toBe(0)
    expect(wrapper.find('.lock-screen__error').text()).toContain('一時的にロック')
    expect(wrapper.find('[data-testid="pin-input-stub"]').attributes('data-disabled')).toBe('false')
    // 生体認証エラーでは PinInput の error prop（シェイク＋500ms後クリア）を発火させない
    expect(wrapper.find('[data-testid="pin-input-stub"]').attributes('data-error')).toBe('false')

    wrapper.unmount()
  })

  it('Android版で一時的なセンサー利用不可（hw_unavailable + enabled: true）時は生体認証を起動せずPINのみ表示する', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'
    lockStore.isLocked = true

    mockGetAndroidStatus.mockResolvedValueOnce({
      available: false,
      status: 'hw_unavailable',
      enabled: true,
      autoDisabled: false,
      platform: 'android',
    })

    const wrapper = await mountSuspended(LockScreen, stubOptions())
    await flushPromises()

    expect(mockAuthenticateAndroid).not.toHaveBeenCalled()
    expect(lockStore.androidBiometricEnabled).toBe(true)
    expect(wrapper.find('[data-testid="biometric-unlock-button"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('アンマウント後にステータス取得が完了しても生体認証プロンプトを起動しない', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'
    lockStore.isLocked = true

    let resolveStatus!: (value: AndroidBiometricStatusResult) => void
    mockGetAndroidStatus.mockReturnValueOnce(new Promise<AndroidBiometricStatusResult>((resolve) => {
      resolveStatus = resolve
    }))

    const wrapper = await mountSuspended(LockScreen, stubOptions())
    wrapper.unmount()

    resolveStatus({
      available: true,
      status: 'available',
      enabled: true,
      autoDisabled: false,
      platform: 'android',
    })
    await flushPromises()

    expect(mockAuthenticateAndroid).not.toHaveBeenCalled()
  })

  it('Android版で端末の生体情報未登録化（autoDisabled）検知時は生体ボタンを非表示にしてPIN誘導する', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'
    lockStore.isLocked = true

    mockGetAndroidStatus.mockResolvedValueOnce({
      available: false,
      status: 'not_enrolled',
      enabled: false,
      autoDisabled: true,
      platform: 'android',
    })

    const wrapper = await mountSuspended(LockScreen, stubOptions())
    await flushPromises()

    expect(mockAuthenticateAndroid).not.toHaveBeenCalled()
    expect(lockStore.isLocked).toBe(true)
    expect(lockStore.androidBiometricEnabled).toBe(false)
    expect(wrapper.find('[data-testid="biometric-unlock-button"]').exists()).toBe(false)
    expect(wrapper.find('.lock-screen__error').text()).toContain('PINコードで解除')
    expect(wrapper.find('[data-testid="pin-input-stub"]').attributes('data-error')).toBe('false')

    wrapper.unmount()
  })

  it('PIN試行回数上限到達時はAndroidでも生体認証の自動起動・ボタン表示を抑止する', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'
    lockStore.isLocked = true
    lockStore.failedAttempts = lockStore.maxAttempts

    const wrapper = await mountSuspended(LockScreen, stubOptions())
    await flushPromises()

    expect(mockAuthenticateAndroid).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="biometric-unlock-button"]').exists()).toBe(false)
    expect(wrapper.find('.lock-screen__blocked').exists()).toBe(true)

    wrapper.unmount()
  })

  it('Web/PWA版では自動起動せず、ボタン押下で既存WebAuthnによるロック解除を行う', async () => {
    mockIsAndroidPlatform.mockReturnValue(false)
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'
    lockStore.biometricEnabled = true
    lockStore.biometricCredentialId = btoa('cred-123')
    lockStore.isLocked = true

    const origPublicKeyCredential = window.PublicKeyCredential
    const origCredentials = navigator.credentials
    const mockGet = vi.fn().mockResolvedValue({ id: 'cred-123' })

    Object.defineProperty(window, 'PublicKeyCredential', {
      configurable: true,
      value: {
        isUserVerifyingPlatformAuthenticatorAvailable: vi.fn().mockResolvedValue(true),
      },
    })
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: {
        get: mockGet,
      },
    })

    try {
      const wrapper = await mountSuspended(LockScreen, stubOptions())
      await flushPromises()

      // Web版は自動起動しない
      expect(mockGet).not.toHaveBeenCalled()
      const button = wrapper.find('[data-testid="biometric-unlock-button"]')
      expect(button.exists()).toBe(true)

      await button.trigger('click')
      await flushPromises()

      expect(mockGet).toHaveBeenCalledOnce()
      expect(lockStore.isLocked).toBe(false)

      wrapper.unmount()
    }
    finally {
      Object.defineProperty(window, 'PublicKeyCredential', {
        configurable: true,
        value: origPublicKeyCredential,
      })
      Object.defineProperty(navigator, 'credentials', {
        configurable: true,
        value: origCredentials,
      })
    }
  })
})
