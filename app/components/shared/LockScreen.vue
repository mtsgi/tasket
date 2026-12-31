<script setup lang="ts">
/**
 * ロック画面コンポーネント
 * PINコード入力と生体認証（Android BiometricPrompt / Web WebAuthn）によるアプリのロック解除UI
 */
import { useLockStore } from '~/stores/lock'
import PinInput from '~/components/shared/PinInput.vue'
import {
  authenticateAndroidBiometric,
  isAndroidBiometricSupportedPlatform,
} from '~/utils/biometricAuth'

const lockStore = useLockStore()
const pinInputRef = ref<InstanceType<typeof PinInput> | null>(null)
const { t } = useI18n()

// UI状態
const errorMessage = ref<string>('')
const isVerifying = ref(false)
// PIN検証失敗時のみ true にして PinInput のシェイク＋入力クリア演出を発火させる（生体認証エラーと分離）
const showPinError = ref(false)
const isBiometricAvailable = ref(false)
const hasAutoPrompted = ref(false)
let isUnmounted = false
let errorClearTimer: ReturnType<typeof setTimeout> | null = null

function clearErrorTimer() {
  if (errorClearTimer !== null) {
    clearTimeout(errorClearTimer)
    errorClearTimer = null
  }
}

function setErrorMessage(message: string, autoClearMs?: number) {
  clearErrorTimer()
  errorMessage.value = message
  if (autoClearMs && autoClearMs > 0) {
    errorClearTimer = setTimeout(() => {
      if (isUnmounted) return
      errorMessage.value = ''
      errorClearTimer = null
    }, autoClearMs)
  }
}

/**
 * PINコード入力完了時の処理
 */
async function handlePinComplete(pin: string) {
  if (isVerifying.value) return

  clearErrorTimer()
  isVerifying.value = true
  errorMessage.value = ''
  showPinError.value = false

  try {
    const isValid = await lockStore.verifyPin(pin)
    if (isUnmounted) return

    if (!isValid) {
      showPinError.value = true
      const remainingAttempts = lockStore.maxAttempts - lockStore.failedAttempts

      if (remainingAttempts > 0) {
        errorMessage.value = t('PINコードが正しくありません（残り{count}回）', { count: remainingAttempts })
      }
      else {
        errorMessage.value = t('試行回数が上限に達しました')
      }
    }
  }
  catch {
    if (isUnmounted) return
    showPinError.value = true
    errorMessage.value = t('認証エラーが発生しました')
  }
  finally {
    if (!isUnmounted) {
      isVerifying.value = false
    }
  }
}

/**
 * Android ネイティブ生体認証を試行
 */
async function tryAndroidBiometric() {
  if (!isBiometricAvailable.value || isVerifying.value || !lockStore.canAttempt) return

  clearErrorTimer()
  isVerifying.value = true

  try {
    const result = await authenticateAndroidBiometric({
      title: 'Tasket',
      subtitle: t('指紋認証・顔認証でTasketのロックを解除'),
      negativeButtonText: t('PINコードを使用'),
    })
    if (isUnmounted) return

    if (result.ok) {
      errorMessage.value = ''
      showPinError.value = false
      lockStore.unlock()
      return
    }

    // ユーザーキャンセル・NegativeButton（「PINコードを使用」）・バックグラウンド遷移（ACTIVITY_UNAVAILABLE）は
    // エラー表示せず静かにPIN入力へ戻す
    if (result.isCancel || result.errorCode === 'ACTIVITY_UNAVAILABLE') {
      return
    }

    if (result.autoDisabled) {
      lockStore.androidBiometricEnabled = false
      lockStore.androidBiometricStatus = {
        ...lockStore.androidBiometricStatus,
        available: false,
        enabled: false,
        autoDisabled: true,
      }
      isBiometricAvailable.value = false
      setErrorMessage(t('端末の生体認証設定が変更されたため、生体認証を無効化しました。PINコードで解除してください'))
      return
    }

    if (result.errorCode === 'LOCKOUT') {
      setErrorMessage(t('生体認証が一時的にロックされました。しばらく待つか、PINコードで解除してください'))
      return
    }

    if (result.errorCode === 'LOCKOUT_PERMANENT') {
      setErrorMessage(t('生体認証がロックされました。PINコードで解除してください'))
      return
    }

    if (result.errorCode === 'HW_UNAVAILABLE' || result.errorCode === 'SECURITY_UPDATE_REQUIRED') {
      setErrorMessage(t('生体認証を一時的に利用できません。PINコードで解除してください'))
      return
    }

    if (result.errorCode === 'NOT_ENABLED') {
      lockStore.androidBiometricEnabled = false
      isBiometricAvailable.value = false
      return
    }

    setErrorMessage(t('生体認証に失敗しました'), 3000)
  }
  finally {
    if (!isUnmounted) {
      isVerifying.value = false
    }
  }
}

/**
 * 生体認証を試行（Android: BiometricPrompt / Web: WebAuthn）
 */
async function tryBiometric() {
  if (!isBiometricAvailable.value || isVerifying.value || !lockStore.canAttempt) return

  if (isAndroidBiometricSupportedPlatform()) {
    await tryAndroidBiometric()
    return
  }

  clearErrorTimer()
  isVerifying.value = true

  try {
    // 暗号学的に安全なランダムチャレンジを生成
    const challenge = new Uint8Array(32)
    crypto.getRandomValues(challenge)

    // 保存されたクレデンシャルIDを取得
    const allowCredentials = lockStore.biometricCredentialId
      ? [{
          id: Uint8Array.from(atob(lockStore.biometricCredentialId).split(''), c => c.charCodeAt(0)),
          type: 'public-key' as const,
        }]
      : []

    // Web Authentication APIを使用
    const credential = await navigator.credentials.get({
      publicKey: {
        challenge,
        timeout: 60000,
        userVerification: 'required',
        allowCredentials,
      },
    })
    if (isUnmounted) return

    if (credential) {
      errorMessage.value = ''
      showPinError.value = false
      lockStore.unlock()
    }
  }
  catch {
    if (isUnmounted) return
    // ユーザーがキャンセルした場合やエラー時
    setErrorMessage(t('生体認証に失敗しました'), 3000)
  }
  finally {
    if (!isUnmounted) {
      isVerifying.value = false
    }
  }
}

/**
 * 生体認証が利用可能かチェック
 */
async function checkBiometricAvailability() {
  if (typeof window === 'undefined') return

  if (isAndroidBiometricSupportedPlatform()) {
    const status = await lockStore.refreshAndroidBiometricStatus()
    if (isUnmounted) return

    isBiometricAvailable.value = status.available && status.enabled
    if (status.autoDisabled) {
      setErrorMessage(t('端末の生体認証設定が変更されたため、生体認証を無効化しました。PINコードで解除してください'))
      return
    }
    if (isBiometricAvailable.value && lockStore.canAttempt && !hasAutoPrompted.value) {
      hasAutoPrompted.value = true
      void tryAndroidBiometric()
    }
    return
  }

  // Web/PWA: PublicKeyCredentialがサポートされているか確認
  if (window.PublicKeyCredential) {
    try {
      const available = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
      if (isUnmounted) return
      isBiometricAvailable.value = available && lockStore.biometricEnabled
    }
    catch {
      if (isUnmounted) return
      isBiometricAvailable.value = false
    }
  }
}

onMounted(() => {
  void checkBiometricAvailability()
})

onUnmounted(() => {
  isUnmounted = true
  clearErrorTimer()
})
</script>

<template>
  <div class="lock-screen">
    <div class="lock-screen__content">
      <!-- アプリアイコン -->
      <div class="lock-screen__logo">
        <Icon
          name="mdi:lock"
          class="logo-icon"
        />
      </div>

      <!-- タイトル -->
      <h1 class="lock-screen__title">
        Tasket
      </h1>

      <p class="lock-screen__subtitle">
        {{ $t('PINコードを入力してください') }}
      </p>

      <!-- エラーメッセージ -->
      <Transition name="error">
        <div
          v-if="errorMessage"
          class="lock-screen__error"
        >
          <Icon name="mdi:alert-circle" />
          {{ errorMessage }}
        </div>
      </Transition>

      <!-- PIN入力 -->
      <PinInput
        ref="pinInputRef"
        :disabled="isVerifying || !lockStore.canAttempt"
        :error="showPinError"
        @complete="handlePinComplete"
      />

      <!-- 生体認証ボタン -->
      <div
        v-if="isBiometricAvailable && lockStore.canAttempt"
        class="lock-screen__biometric"
      >
        <UiButton
          variant="secondary"
          :disabled="isVerifying || !lockStore.canAttempt"
          data-testid="biometric-unlock-button"
          @click="tryBiometric"
        >
          <Icon name="mdi:fingerprint" />
          {{ $t('生体認証で解除') }}
        </UiButton>
      </div>

      <!-- 試行回数制限に達した場合 -->
      <div
        v-if="!lockStore.canAttempt"
        class="lock-screen__blocked"
      >
        <Icon name="mdi:lock-alert" />
        <p>{{ $t('試行回数が上限に達しました') }}</p>
        <p class="blocked-hint">
          {{ $t('アプリを再起動してください') }}
        </p>
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.lock-screen {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;

  // ダークモード対応
  .dark-mode & {
    background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
  }

  &__content {
    width: 100%;
    max-width: 400px;
    padding: 32px;
    text-align: center;
  }

  &__logo {
    margin-bottom: 24px;

    .logo-icon {
      font-size: 80px;
      color: white;
      filter: drop-shadow(0 4px 8px rgba(0, 0, 0, 0.1));
    }
  }

  &__title {
    font-size: 32px;
    font-weight: 700;
    color: white;
    margin-bottom: 8px;
    text-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
  }

  &__subtitle {
    font-size: 16px;
    color: rgba(255, 255, 255, 0.9);
    margin-bottom: 32px;
  }

  &__error {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 12px 16px;
    background-color: rgba(244, 67, 54, 0.9);
    color: white;
    border-radius: 8px;
    font-size: 14px;
    margin-bottom: 16px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
  }

  &__biometric {
    margin-top: 24px;
  }

  &__blocked {
    margin-top: 24px;
    padding: 20px;
    background-color: rgba(244, 67, 54, 0.9);
    border-radius: 12px;
    color: white;

    > :first-child {
      font-size: 48px;
      margin-bottom: 12px;
    }

    p {
      margin: 8px 0;
      font-size: 16px;
      font-weight: 500;
    }

    .blocked-hint {
      font-size: 14px;
      opacity: 0.9;
      font-weight: normal;
    }
  }
}

// エラーアニメーション
.error-enter-active,
.error-leave-active {
  transition: all 0.3s ease;
}

.error-enter-from,
.error-leave-to {
  opacity: 0;
  transform: translateY(-10px);
}

@media (max-width: 600px) {
  .lock-screen {
    &__content {
      padding: 24px 16px;
    }

    &__logo {
      .logo-icon {
        font-size: 64px;
      }
    }

    &__title {
      font-size: 28px;
    }

    &__subtitle {
      font-size: 14px;
      margin-bottom: 24px;
    }

    &__blocked {
      padding: 16px;

      > :first-child {
        font-size: 40px;
      }

      p {
        font-size: 14px;
      }

      .blocked-hint {
        font-size: 12px;
      }
    }
  }
}
</style>
