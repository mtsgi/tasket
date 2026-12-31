import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import SettingsPage from '~/pages/settings.vue'
import { useLockStore } from '~/stores/lock'
import type { AndroidBiometricStatusResult, BiometricAuthActionResult } from '~/utils/biometricAuth'

const mockIsAndroidNativeApp = vi.fn(() => true)
const mockGetAndroidStatus = vi.fn<() => Promise<AndroidBiometricStatusResult>>()
const mockEnableAndroid = vi.fn<() => Promise<BiometricAuthActionResult>>()
const mockDisableAndroid = vi.fn<() => Promise<void>>()

vi.mock('~/utils/healthConnect', async () => {
  const actual = await vi.importActual<typeof import('~/utils/healthConnect')>('~/utils/healthConnect')
  return {
    ...actual,
    isAndroidNativeApp: () => mockIsAndroidNativeApp(),
    checkHealthConnectAvailability: vi.fn().mockResolvedValue({
      available: false,
      status: 'unavailable',
      platform: 'android',
    }),
  }
})

vi.mock('~/utils/mealAi', async () => {
  const actual = await vi.importActual<typeof import('~/utils/mealAi')>('~/utils/mealAi')
  return {
    ...actual,
    checkMealAiAvailability: vi.fn().mockResolvedValue({
      available: false,
      status: 'unavailable',
      platform: 'android',
    }),
  }
})

vi.mock('~/utils/biometricAuth', () => ({
  isAndroidBiometricSupportedPlatform: () => mockIsAndroidNativeApp(),
  getAndroidBiometricStatus: () => mockGetAndroidStatus(),
  enableAndroidBiometric: () => mockEnableAndroid(),
  authenticateAndroidBiometric: vi.fn().mockResolvedValue({ ok: true }),
  disableAndroidBiometric: () => mockDisableAndroid(),
}))

function mountOptions() {
  return {
    global: {
      stubs: {
        Icon: true,
        PinInput: true,
        PresetManager: true,
        ExpenseCategoryManager: true,
        UiModal: true,
        UiButton: {
          props: ['disabled', 'variant', 'block'],
          emits: ['click'],
          template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
        },
      },
    },
  }
}

describe('settings.vue biometric settings (Android / Web)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockIsAndroidNativeApp.mockReturnValue(true)
    mockGetAndroidStatus.mockResolvedValue({
      available: true,
      status: 'available',
      enabled: false,
      autoDisabled: false,
      platform: 'android',
    })
    mockEnableAndroid.mockResolvedValue({ ok: true })
    mockDisableAndroid.mockResolvedValue(undefined)
  })

  it('Android版で生体認証ON時は本人認証成功時のみ有効化し、キャンセル時は静かにOFFへ戻す', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'

    // 1回目はキャンセル、2回目は成功
    mockEnableAndroid
      .mockResolvedValueOnce({
        ok: false,
        errorCode: 'USER_CANCELED',
        isCancel: true,
        autoDisabled: false,
      })
      .mockResolvedValueOnce({ ok: true })

    const wrapper = await mountSuspended(SettingsPage, mountOptions())
    await flushPromises()

    const toggle = wrapper.find<HTMLInputElement>('[data-testid="android-biometric-toggle"]')
    expect(toggle.exists()).toBe(true)
    expect(toggle.element.checked).toBe(false)

    // キャンセル時はOFFに戻り、エラーバナーも表示しない
    toggle.element.checked = true
    await toggle.trigger('change')
    await flushPromises()

    expect(mockEnableAndroid).toHaveBeenCalledTimes(1)
    expect(lockStore.androidBiometricEnabled).toBe(false)
    expect(toggle.element.checked).toBe(false)
    expect(wrapper.find('[data-testid="android-biometric-status-banner"]').exists()).toBe(false)

    // 認証成功時はONになり、IndexedDBのWebAuthn設定は変更されない
    toggle.element.checked = true
    await toggle.trigger('change')
    await flushPromises()

    expect(mockEnableAndroid).toHaveBeenCalledTimes(2)
    expect(lockStore.androidBiometricEnabled).toBe(true)
    expect(lockStore.biometricEnabled).toBe(false)
    expect(toggle.element.checked).toBe(true)

    // OFF切替でネイティブ無効化が呼ばれる
    toggle.element.checked = false
    await toggle.trigger('change')
    await flushPromises()

    expect(mockDisableAndroid).toHaveBeenCalledOnce()
    expect(lockStore.androidBiometricEnabled).toBe(false)

    wrapper.unmount()
  })

  it('Android版で生体情報未登録（not_enrolled）時はトグルを無効化し案内バナーを表示する', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'

    mockGetAndroidStatus.mockResolvedValueOnce({
      available: false,
      status: 'not_enrolled',
      enabled: false,
      autoDisabled: false,
      platform: 'android',
    })

    const wrapper = await mountSuspended(SettingsPage, mountOptions())
    await flushPromises()

    const toggle = wrapper.find<HTMLInputElement>('[data-testid="android-biometric-toggle"]')
    expect(toggle.element.disabled).toBe(true)
    expect(wrapper.find('[data-testid="android-biometric-unavailable-banner"]').exists()).toBe(true)

    wrapper.unmount()
  })

  it('Android版で有効化時のNOT_ENROLLED失敗では利用不可バナーのみ表示し警告を二重表示しない', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'

    mockGetAndroidStatus
      .mockResolvedValueOnce({
        available: true,
        status: 'available',
        enabled: false,
        autoDisabled: false,
        platform: 'android',
      })
      .mockResolvedValueOnce({
        available: false,
        status: 'not_enrolled',
        enabled: false,
        autoDisabled: false,
        platform: 'android',
      })
    mockEnableAndroid.mockResolvedValueOnce({
      ok: false,
      errorCode: 'NOT_ENROLLED',
      isCancel: false,
      autoDisabled: true,
    })

    const wrapper = await mountSuspended(SettingsPage, mountOptions())
    await flushPromises()

    const toggle = wrapper.find<HTMLInputElement>('[data-testid="android-biometric-toggle"]')
    toggle.element.checked = true
    await toggle.trigger('change')
    await flushPromises()

    expect(wrapper.find('[data-testid="android-biometric-unavailable-banner"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="android-biometric-status-banner"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('Android版で有効化時のLOCKOUT / LOCKOUT_PERMANENTは設定画面向けの案内文言を表示する', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'

    mockEnableAndroid
      .mockResolvedValueOnce({
        ok: false,
        errorCode: 'LOCKOUT',
        isCancel: false,
        autoDisabled: false,
      })
      .mockResolvedValueOnce({
        ok: false,
        errorCode: 'LOCKOUT_PERMANENT',
        isCancel: false,
        autoDisabled: false,
      })

    const wrapper = await mountSuspended(SettingsPage, mountOptions())
    await flushPromises()

    const toggle = wrapper.find<HTMLInputElement>('[data-testid="android-biometric-toggle"]')
    toggle.element.checked = true
    await toggle.trigger('change')
    await flushPromises()

    const lockoutBanner = wrapper.find('[data-testid="android-biometric-status-banner"]').text()
    expect(lockoutBanner).toContain('しばらく待ってから再度お試しください')
    expect(lockoutBanner).not.toContain('PINコードで解除')

    toggle.element.checked = true
    await toggle.trigger('change')
    await flushPromises()

    const permanentBanner = wrapper.find('[data-testid="android-biometric-status-banner"]').text()
    expect(permanentBanner).toContain('端末の画面ロック解除後に再度お試しください')
    expect(permanentBanner).not.toContain('PINコードで解除')

    wrapper.unmount()
  })

  it('Android版で一時的なセンサー利用不可（hw_unavailable）でも登録済みなら手動OFFできる', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'

    mockGetAndroidStatus.mockResolvedValueOnce({
      available: false,
      status: 'hw_unavailable',
      enabled: true,
      autoDisabled: false,
      platform: 'android',
    })

    const wrapper = await mountSuspended(SettingsPage, mountOptions())
    await flushPromises()

    const toggle = wrapper.find<HTMLInputElement>('[data-testid="android-biometric-toggle"]')
    expect(toggle.element.checked).toBe(true)
    expect(toggle.element.disabled).toBe(false)

    toggle.element.checked = false
    await toggle.trigger('change')
    await flushPromises()

    expect(mockDisableAndroid).toHaveBeenCalledOnce()
    expect(lockStore.androidBiometricEnabled).toBe(false)
    // OFFになった後はセンサー利用不可のため再ON不可（disabled）になる
    expect(toggle.element.disabled).toBe(true)

    wrapper.unmount()
  })

  it('Android版でOS設定からアプリ復帰（focus）時に生体認証ステータスを再取得しトグルを有効化する', async () => {
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'

    mockGetAndroidStatus
      .mockResolvedValueOnce({
        available: false,
        status: 'not_enrolled',
        enabled: false,
        autoDisabled: false,
        platform: 'android',
      })
      .mockResolvedValueOnce({
        available: true,
        status: 'available',
        enabled: false,
        autoDisabled: false,
        platform: 'android',
      })

    const wrapper = await mountSuspended(SettingsPage, mountOptions())
    await flushPromises()

    const toggle = wrapper.find<HTMLInputElement>('[data-testid="android-biometric-toggle"]')
    expect(toggle.element.disabled).toBe(true)

    window.dispatchEvent(new Event('focus'))
    await flushPromises()

    expect(toggle.element.disabled).toBe(false)
    expect(wrapper.find('[data-testid="android-biometric-unavailable-banner"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('Web/PWA版ではAndroid用トグルではなく既存のWebAuthnトグルを表示する', async () => {
    mockIsAndroidNativeApp.mockReturnValue(false)
    const lockStore = useLockStore()
    lockStore.$reset()
    lockStore.enabled = true
    lockStore.pinHash = 'pin-hash'

    const wrapper = await mountSuspended(SettingsPage, mountOptions())
    await flushPromises()

    expect(wrapper.find('[data-testid="android-biometric-toggle"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="web-biometric-toggle"]').exists()).toBe(true)

    wrapper.unmount()
  })
})
