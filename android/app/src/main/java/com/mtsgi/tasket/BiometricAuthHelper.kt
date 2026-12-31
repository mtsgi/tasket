package com.mtsgi.tasket

import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt

/**
 * Android 生体認証（BiometricPrompt / BiometricManager）の純粋ロジックヘルパー。
 * JVM 単体テストから直接検証できるよう Android ランタイム依存を持たない形で定義する。
 */
object BiometricAuthHelper {

    const val PREFS_NAME = "tasket_biometric_prefs"
    const val KEY_ENABLED = "biometric_enabled"

    const val DEFAULT_TITLE = "Tasket"
    const val DEFAULT_NEGATIVE_BUTTON_TEXT = "PIN"

    const val STATUS_AVAILABLE = "available"
    const val STATUS_NOT_ENROLLED = "not_enrolled"
    const val STATUS_NO_HARDWARE = "no_hardware"
    const val STATUS_HW_UNAVAILABLE = "hw_unavailable"
    const val STATUS_SECURITY_UPDATE_REQUIRED = "security_update_required"
    const val STATUS_UNAVAILABLE = "unavailable"

    const val CODE_USER_CANCELED = "USER_CANCELED"
    const val CODE_NEGATIVE_BUTTON = "NEGATIVE_BUTTON"
    const val CODE_LOCKOUT = "LOCKOUT"
    const val CODE_LOCKOUT_PERMANENT = "LOCKOUT_PERMANENT"
    const val CODE_NOT_ENROLLED = "NOT_ENROLLED"
    const val CODE_NO_HARDWARE = "NO_HARDWARE"
    const val CODE_HW_UNAVAILABLE = "HW_UNAVAILABLE"
    const val CODE_SECURITY_UPDATE_REQUIRED = "SECURITY_UPDATE_REQUIRED"
    const val CODE_UNAVAILABLE = "UNAVAILABLE"
    const val CODE_NOT_ENABLED = "NOT_ENABLED"
    const val CODE_BUSY = "BUSY"
    const val CODE_ACTIVITY_UNAVAILABLE = "ACTIVITY_UNAVAILABLE"
    const val CODE_UNKNOWN = "UNKNOWN"

    data class AvailabilityInfo(
        val available: Boolean,
        val status: String,
    )

    data class AuthErrorInfo(
        val code: String,
        val isCancel: Boolean,
        val shouldDisableRegistration: Boolean,
    )

    data class PromptTexts(
        val title: String,
        val subtitle: String?,
        val negativeButtonText: String,
    )

    /**
     * BiometricManager.canAuthenticate(BIOMETRIC_STRONG) の戻り値を構造化ステータスへ変換する
     */
    fun mapCanAuthenticateStatus(code: Int): AvailabilityInfo {
        return when (code) {
            BiometricManager.BIOMETRIC_SUCCESS -> AvailabilityInfo(
                available = true,
                status = STATUS_AVAILABLE,
            )
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> AvailabilityInfo(
                available = false,
                status = STATUS_NOT_ENROLLED,
            )
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> AvailabilityInfo(
                available = false,
                status = STATUS_NO_HARDWARE,
            )
            BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE -> AvailabilityInfo(
                available = false,
                status = STATUS_HW_UNAVAILABLE,
            )
            BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED -> AvailabilityInfo(
                available = false,
                status = STATUS_SECURITY_UPDATE_REQUIRED,
            )
            else -> AvailabilityInfo(
                available = false,
                status = STATUS_UNAVAILABLE,
            )
        }
    }

    /**
     * 利用可否ステータス文字列をエラーコードへ変換する
     */
    fun mapAvailabilityStatusToErrorCode(status: String): String {
        return when (status) {
            STATUS_NOT_ENROLLED -> CODE_NOT_ENROLLED
            STATUS_NO_HARDWARE -> CODE_NO_HARDWARE
            STATUS_HW_UNAVAILABLE -> CODE_HW_UNAVAILABLE
            STATUS_SECURITY_UPDATE_REQUIRED -> CODE_SECURITY_UPDATE_REQUIRED
            else -> CODE_UNAVAILABLE
        }
    }

    /**
     * 端末側の生体認証状態によりアプリ側の登録フラグを自動無効化すべきか判定する。
     * 生体情報の全削除（not_enrolled）やハードウェア非搭載（no_hardware）の場合は、
     * 後続の再登録で本人確認なしに自動復活することを防ぐため無効化する。
     */
    fun shouldAutoDisableOnAvailability(status: String): Boolean {
        return status == STATUS_NOT_ENROLLED || status == STATUS_NO_HARDWARE
    }

    /**
     * BiometricPrompt.AuthenticationCallback の errorCode を構造化エラー情報へ変換する
     */
    fun mapAuthErrorCode(errorCode: Int): AuthErrorInfo {
        return when (errorCode) {
            BiometricPrompt.ERROR_USER_CANCELED,
            BiometricPrompt.ERROR_CANCELED -> AuthErrorInfo(
                code = CODE_USER_CANCELED,
                isCancel = true,
                shouldDisableRegistration = false,
            )
            BiometricPrompt.ERROR_NEGATIVE_BUTTON -> AuthErrorInfo(
                code = CODE_NEGATIVE_BUTTON,
                isCancel = true,
                shouldDisableRegistration = false,
            )
            BiometricPrompt.ERROR_LOCKOUT -> AuthErrorInfo(
                code = CODE_LOCKOUT,
                isCancel = false,
                shouldDisableRegistration = false,
            )
            BiometricPrompt.ERROR_LOCKOUT_PERMANENT -> AuthErrorInfo(
                code = CODE_LOCKOUT_PERMANENT,
                isCancel = false,
                shouldDisableRegistration = false,
            )
            BiometricPrompt.ERROR_NO_BIOMETRICS -> AuthErrorInfo(
                code = CODE_NOT_ENROLLED,
                isCancel = false,
                shouldDisableRegistration = true,
            )
            BiometricPrompt.ERROR_HW_NOT_PRESENT -> AuthErrorInfo(
                code = CODE_NO_HARDWARE,
                isCancel = false,
                shouldDisableRegistration = true,
            )
            BiometricPrompt.ERROR_HW_UNAVAILABLE -> AuthErrorInfo(
                code = CODE_HW_UNAVAILABLE,
                isCancel = false,
                shouldDisableRegistration = false,
            )
            BiometricPrompt.ERROR_SECURITY_UPDATE_REQUIRED -> AuthErrorInfo(
                code = CODE_SECURITY_UPDATE_REQUIRED,
                isCancel = false,
                shouldDisableRegistration = false,
            )
            else -> AuthErrorInfo(
                code = CODE_UNKNOWN,
                isCancel = false,
                shouldDisableRegistration = false,
            )
        }
    }

    /**
     * BiometricPrompt.PromptInfo に渡す文言を安全な値に正規化する。
     * 空文字や空白のみの場合はデフォルト値にフォールバックし、Builder 例外を防ぐ。
     */
    fun resolvePromptTexts(
        title: String?,
        subtitle: String?,
        negativeButtonText: String?,
    ): PromptTexts {
        val resolvedTitle = title?.trim()?.takeIf { it.isNotEmpty() } ?: DEFAULT_TITLE
        val resolvedSubtitle = subtitle?.trim()?.takeIf { it.isNotEmpty() }
        val resolvedNegative = negativeButtonText?.trim()?.takeIf { it.isNotEmpty() }
            ?: DEFAULT_NEGATIVE_BUTTON_TEXT
        return PromptTexts(
            title = resolvedTitle,
            subtitle = resolvedSubtitle,
            negativeButtonText = resolvedNegative,
        )
    }

    /**
     * FragmentActivity / FragmentManager が BiometricPrompt.authenticate() を安全に実行できる状態か判定する。
     * isStateSaved == true のまま authenticate() を呼ぶと例外もコールバックも発行されずサイレント復帰するため事前遮断する。
     */
    fun canShowBiometricPrompt(
        isFinishing: Boolean,
        isDestroyed: Boolean,
        isStateSaved: Boolean,
        isAtLeastResumed: Boolean,
    ): Boolean {
        return !isFinishing && !isDestroyed && !isStateSaved && isAtLeastResumed
    }
}
