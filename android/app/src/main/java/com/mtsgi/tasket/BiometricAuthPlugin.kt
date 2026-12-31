package com.mtsgi.tasket

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Tasket用 Android 標準生体認証（BiometricPrompt）Capacitor プラグイン。
 * - 認証強度は BIOMETRIC_STRONG のみ許可（DEVICE_CREDENTIAL フォールバックなし）
 * - 有効化フラグは OS バックアップ・端末間転送除外対象の端末ローカル SharedPreferences に保存する
 * - 端末側で生体情報が未登録化・ハードウェア非搭載化された場合は登録フラグを自動無効化する
 */
@CapacitorPlugin(name = "BiometricAuth")
class BiometricAuthPlugin : Plugin() {

    companion object {
        private const val TAG = "BiometricAuthPlugin"
        private const val ALLOWED_AUTHENTICATORS = BiometricManager.Authenticators.BIOMETRIC_STRONG
    }

    private val isAuthenticating = AtomicBoolean(false)
    private val promptLock = Any()
    private var activePrompt: BiometricPrompt? = null

    private fun getPrefs(): SharedPreferences {
        return context.getSharedPreferences(BiometricAuthHelper.PREFS_NAME, Context.MODE_PRIVATE)
    }

    private fun isRegistered(): Boolean {
        return getPrefs().getBoolean(BiometricAuthHelper.KEY_ENABLED, false)
    }

    private fun setRegistered(enabled: Boolean) {
        val editor = getPrefs().edit()
        if (enabled) {
            editor.putBoolean(BiometricAuthHelper.KEY_ENABLED, true)
        } else {
            editor.remove(BiometricAuthHelper.KEY_ENABLED)
        }
        editor.apply()
    }

    private fun isActivityReadyForPrompt(hostActivity: FragmentActivity?): Boolean {
        if (hostActivity == null) return false
        return BiometricAuthHelper.canShowBiometricPrompt(
            isFinishing = hostActivity.isFinishing,
            isDestroyed = hostActivity.isDestroyed,
            isStateSaved = hostActivity.supportFragmentManager.isStateSaved,
            isAtLeastResumed = hostActivity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED),
        )
    }

    private fun cancelActivePromptSafely() {
        val promptToCancel = synchronized(promptLock) {
            val current = activePrompt
            activePrompt = null
            isAuthenticating.set(false)
            current
        } ?: return

        try {
            ContextCompat.getMainExecutor(context).execute {
                try {
                    promptToCancel.cancelAuthentication()
                } catch (e: Exception) {
                    Log.w(TAG, "Failed to cancel active BiometricPrompt: ${e.javaClass.simpleName}")
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to schedule BiometricPrompt cancellation: ${e.javaClass.simpleName}")
        }
    }

    private fun checkAvailability(): BiometricAuthHelper.AvailabilityInfo {
        val resultCode = BiometricManager.from(context).canAuthenticate(ALLOWED_AUTHENTICATORS)
        return BiometricAuthHelper.mapCanAuthenticateStatus(resultCode)
    }

    override fun handleOnDestroy() {
        cancelActivePromptSafely()
        super.handleOnDestroy()
    }

    /**
     * 端末の生体認証利用可否およびアプリ側の登録状態を返す。
     * 端末側で生体情報が全削除されていた場合は、登録フラグを自動無効化する。
     */
    @PluginMethod
    fun getStatus(call: PluginCall) {
        try {
            val availability = checkAvailability()
            var enabled = isRegistered()
            var autoDisabled = false

            if (enabled && BiometricAuthHelper.shouldAutoDisableOnAvailability(availability.status)) {
                setRegistered(false)
                enabled = false
                autoDisabled = true
            }

            val result = JSObject()
                .put("available", availability.available)
                .put("status", availability.status)
                .put("enabled", enabled)
                .put("autoDisabled", autoDisabled)
                .put("platform", "android")
            call.resolve(result)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to inspect biometric status", e)
            call.reject(
                "Failed to inspect biometric status",
                BiometricAuthHelper.CODE_UNKNOWN,
                JSObject().put("errorCode", BiometricAuthHelper.CODE_UNKNOWN),
            )
        }
    }

    /**
     * 本人認証（BiometricPrompt）を実行し、成功した場合のみ生体認証を有効化する。
     */
    @PluginMethod
    fun enable(call: PluginCall) {
        val availability = checkAvailability()
        if (!availability.available) {
            val errorCode = BiometricAuthHelper.mapAvailabilityStatusToErrorCode(availability.status)
            var autoDisabled = false
            if (isRegistered() && BiometricAuthHelper.shouldAutoDisableOnAvailability(availability.status)) {
                setRegistered(false)
                autoDisabled = true
            }
            call.reject(
                "Biometric authentication is not available ($errorCode)",
                errorCode,
                JSObject()
                    .put("errorCode", errorCode)
                    .put("autoDisabled", autoDisabled),
            )
            return
        }

        launchBiometricPrompt(
            call = call,
            onSuccess = {
                setRegistered(true)
                JSObject().put("enabled", true)
            },
            disableRegistrationOnUnavailableError = false,
        )
    }

    /**
     * 登録済みの生体認証で本人認証を実行する（ロック解除用）。
     */
    @PluginMethod
    fun authenticate(call: PluginCall) {
        if (!isRegistered()) {
            call.reject(
                "Biometric authentication is not enabled",
                BiometricAuthHelper.CODE_NOT_ENABLED,
                JSObject()
                    .put("errorCode", BiometricAuthHelper.CODE_NOT_ENABLED)
                    .put("autoDisabled", false),
            )
            return
        }

        val availability = checkAvailability()
        if (!availability.available) {
            val errorCode = BiometricAuthHelper.mapAvailabilityStatusToErrorCode(availability.status)
            var autoDisabled = false
            if (BiometricAuthHelper.shouldAutoDisableOnAvailability(availability.status)) {
                setRegistered(false)
                autoDisabled = true
            }
            call.reject(
                "Biometric authentication is not available ($errorCode)",
                errorCode,
                JSObject()
                    .put("errorCode", errorCode)
                    .put("autoDisabled", autoDisabled),
            )
            return
        }

        launchBiometricPrompt(
            call = call,
            onSuccess = {
                JSObject().put("authenticated", true)
            },
            disableRegistrationOnUnavailableError = true,
        )
    }

    /**
     * アプリ側の生体認証登録フラグを無効化（削除）する。
     * 進行中のプロンプトがある場合は併せてキャンセルする。
     */
    @PluginMethod
    fun disable(call: PluginCall) {
        try {
            cancelActivePromptSafely()
            setRegistered(false)
            call.resolve(JSObject().put("enabled", false))
        } catch (e: Exception) {
            Log.e(TAG, "Failed to disable biometric authentication", e)
            call.reject(
                "Failed to disable biometric authentication",
                BiometricAuthHelper.CODE_UNKNOWN,
                JSObject().put("errorCode", BiometricAuthHelper.CODE_UNKNOWN),
            )
        }
    }

    private fun launchBiometricPrompt(
        call: PluginCall,
        onSuccess: () -> JSObject,
        disableRegistrationOnUnavailableError: Boolean,
    ) {
        if (!isAuthenticating.compareAndSet(false, true)) {
            call.reject(
                "Biometric authentication is already in progress",
                BiometricAuthHelper.CODE_BUSY,
                JSObject()
                    .put("errorCode", BiometricAuthHelper.CODE_BUSY)
                    .put("autoDisabled", false),
            )
            return
        }

        val hostActivity = activity as? FragmentActivity
        if (!isActivityReadyForPrompt(hostActivity)) {
            isAuthenticating.set(false)
            call.reject(
                "Host activity is not available",
                BiometricAuthHelper.CODE_ACTIVITY_UNAVAILABLE,
                JSObject()
                    .put("errorCode", BiometricAuthHelper.CODE_ACTIVITY_UNAVAILABLE)
                    .put("autoDisabled", false),
            )
            return
        }

        val readyActivity = hostActivity!!
        val texts = BiometricAuthHelper.resolvePromptTexts(
            title = call.getString("title"),
            subtitle = call.getString("subtitle"),
            negativeButtonText = call.getString("negativeButtonText"),
        )

        val promptInfoBuilder = BiometricPrompt.PromptInfo.Builder()
            .setTitle(texts.title)
            .setNegativeButtonText(texts.negativeButtonText)
            .setAllowedAuthenticators(ALLOWED_AUTHENTICATORS)

        if (texts.subtitle != null) {
            promptInfoBuilder.setSubtitle(texts.subtitle)
        }

        val promptInfo = try {
            promptInfoBuilder.build()
        } catch (e: Exception) {
            isAuthenticating.set(false)
            Log.e(TAG, "Failed to build BiometricPrompt.PromptInfo", e)
            call.reject(
                "Failed to prepare biometric prompt",
                BiometricAuthHelper.CODE_UNKNOWN,
                JSObject()
                    .put("errorCode", BiometricAuthHelper.CODE_UNKNOWN)
                    .put("autoDisabled", false),
            )
            return
        }

        val callCompleted = AtomicBoolean(false)

        fun finishLock() {
            synchronized(promptLock) {
                activePrompt = null
            }
            isAuthenticating.set(false)
        }

        readyActivity.runOnUiThread {
            if (!isActivityReadyForPrompt(readyActivity)) {
                finishLock()
                if (callCompleted.compareAndSet(false, true)) {
                    call.reject(
                        "Host activity is not available",
                        BiometricAuthHelper.CODE_ACTIVITY_UNAVAILABLE,
                        JSObject()
                            .put("errorCode", BiometricAuthHelper.CODE_ACTIVITY_UNAVAILABLE)
                            .put("autoDisabled", false),
                    )
                }
                return@runOnUiThread
            }

            try {
                val executor = ContextCompat.getMainExecutor(readyActivity)
                val prompt = BiometricPrompt(
                    readyActivity,
                    executor,
                    object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                            finishLock()
                            if (!callCompleted.compareAndSet(false, true)) return
                            try {
                                call.resolve(onSuccess())
                            } catch (e: Exception) {
                                Log.e(TAG, "Failed to finalize biometric authentication success", e)
                                call.reject(
                                    "Failed to finalize biometric authentication",
                                    BiometricAuthHelper.CODE_UNKNOWN,
                                    JSObject()
                                        .put("errorCode", BiometricAuthHelper.CODE_UNKNOWN)
                                        .put("autoDisabled", false),
                                )
                            }
                        }

                        override fun onAuthenticationFailed() {
                            // 単発の指紋・顔不一致は OS ダイアログ内の再試行に委ねる
                        }

                        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                            finishLock()
                            if (!callCompleted.compareAndSet(false, true)) return

                            val errorInfo = BiometricAuthHelper.mapAuthErrorCode(errorCode)
                            var autoDisabled = false
                            if (disableRegistrationOnUnavailableError && errorInfo.shouldDisableRegistration) {
                                setRegistered(false)
                                autoDisabled = true
                            }
                            call.reject(
                                errString.toString().ifBlank { errorInfo.code },
                                errorInfo.code,
                                JSObject()
                                    .put("errorCode", errorInfo.code)
                                    .put("isCancel", errorInfo.isCancel)
                                    .put("autoDisabled", autoDisabled),
                            )
                        }
                    },
                )

                synchronized(promptLock) {
                    activePrompt = prompt
                }
                prompt.authenticate(promptInfo)
            } catch (e: Exception) {
                finishLock()
                Log.e(TAG, "Failed to show BiometricPrompt", e)
                if (callCompleted.compareAndSet(false, true)) {
                    call.reject(
                        "Failed to display biometric prompt",
                        BiometricAuthHelper.CODE_UNKNOWN,
                        JSObject()
                            .put("errorCode", BiometricAuthHelper.CODE_UNKNOWN)
                            .put("autoDisabled", false),
                    )
                }
            }
        }
    }
}
