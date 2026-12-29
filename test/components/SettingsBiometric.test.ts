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
