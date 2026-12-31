package com.mtsgi.tasket

import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * BiometricAuthHelper の JVM 単体テスト。
 * BiometricManager 利用可否マッピング、BiometricPrompt エラーコード正規化、
 * 自動無効化判定、プロンプト文言サニタイズを検証する。
 */
class BiometricAuthHelperTest {

    @Test
    fun `mapCanAuthenticateStatus maps all BiometricManager codes accurately`() {
        val success = BiometricAuthHelper.mapCanAuthenticateStatus(BiometricManager.BIOMETRIC_SUCCESS)
        assertTrue(success.available)
        assertEquals(BiometricAuthHelper.STATUS_AVAILABLE, success.status)

        val noneEnrolled = BiometricAuthHelper.mapCanAuthenticateStatus(BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED)
        assertFalse(noneEnrolled.available)
        assertEquals(BiometricAuthHelper.STATUS_NOT_ENROLLED, noneEnrolled.status)

        val noHardware = BiometricAuthHelper.mapCanAuthenticateStatus(BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE)
        assertFalse(noHardware.available)
        assertEquals(BiometricAuthHelper.STATUS_NO_HARDWARE, noHardware.status)

        val hwUnavailable = BiometricAuthHelper.mapCanAuthenticateStatus(BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE)
        assertFalse(hwUnavailable.available)
        assertEquals(BiometricAuthHelper.STATUS_HW_UNAVAILABLE, hwUnavailable.status)

        val securityUpdate = BiometricAuthHelper.mapCanAuthenticateStatus(BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED)
        assertFalse(securityUpdate.available)
        assertEquals(BiometricAuthHelper.STATUS_SECURITY_UPDATE_REQUIRED, securityUpdate.status)

        val unsupported = BiometricAuthHelper.mapCanAuthenticateStatus(BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED)
        assertFalse(unsupported.available)
        assertEquals(BiometricAuthHelper.STATUS_UNAVAILABLE, unsupported.status)

        val unknown = BiometricAuthHelper.mapCanAuthenticateStatus(BiometricManager.BIOMETRIC_STATUS_UNKNOWN)
        assertFalse(unknown.available)
        assertEquals(BiometricAuthHelper.STATUS_UNAVAILABLE, unknown.status)
    }

    @Test
    fun `mapAvailabilityStatusToErrorCode converts availability status to error code`() {
        assertEquals(
            BiometricAuthHelper.CODE_NOT_ENROLLED,
            BiometricAuthHelper.mapAvailabilityStatusToErrorCode(BiometricAuthHelper.STATUS_NOT_ENROLLED),
        )
        assertEquals(
            BiometricAuthHelper.CODE_NO_HARDWARE,
            BiometricAuthHelper.mapAvailabilityStatusToErrorCode(BiometricAuthHelper.STATUS_NO_HARDWARE),
        )
        assertEquals(
            BiometricAuthHelper.CODE_HW_UNAVAILABLE,
            BiometricAuthHelper.mapAvailabilityStatusToErrorCode(BiometricAuthHelper.STATUS_HW_UNAVAILABLE),
        )
        assertEquals(
            BiometricAuthHelper.CODE_SECURITY_UPDATE_REQUIRED,
            BiometricAuthHelper.mapAvailabilityStatusToErrorCode(BiometricAuthHelper.STATUS_SECURITY_UPDATE_REQUIRED),
        )
        assertEquals(
            BiometricAuthHelper.CODE_UNAVAILABLE,
            BiometricAuthHelper.mapAvailabilityStatusToErrorCode(BiometricAuthHelper.STATUS_UNAVAILABLE),
        )
    }

    @Test
    fun `shouldAutoDisableOnAvailability disables only when biometrics are removed or hardware is missing`() {
        assertTrue(BiometricAuthHelper.shouldAutoDisableOnAvailability(BiometricAuthHelper.STATUS_NOT_ENROLLED))
        assertTrue(BiometricAuthHelper.shouldAutoDisableOnAvailability(BiometricAuthHelper.STATUS_NO_HARDWARE))
        assertFalse(BiometricAuthHelper.shouldAutoDisableOnAvailability(BiometricAuthHelper.STATUS_AVAILABLE))
        assertFalse(BiometricAuthHelper.shouldAutoDisableOnAvailability(BiometricAuthHelper.STATUS_HW_UNAVAILABLE))
        assertFalse(BiometricAuthHelper.shouldAutoDisableOnAvailability(BiometricAuthHelper.STATUS_SECURITY_UPDATE_REQUIRED))
        assertFalse(BiometricAuthHelper.shouldAutoDisableOnAvailability(BiometricAuthHelper.STATUS_UNAVAILABLE))
    }

    @Test
    fun `mapAuthErrorCode classifies cancel, lockout, enrollment removal, and unknown errors`() {
        val userCanceled = BiometricAuthHelper.mapAuthErrorCode(BiometricPrompt.ERROR_USER_CANCELED)
        assertEquals(BiometricAuthHelper.CODE_USER_CANCELED, userCanceled.code)
        assertTrue(userCanceled.isCancel)
        assertFalse(userCanceled.shouldDisableRegistration)

        val canceled = BiometricAuthHelper.mapAuthErrorCode(BiometricPrompt.ERROR_CANCELED)
        assertEquals(BiometricAuthHelper.CODE_USER_CANCELED, canceled.code)
        assertTrue(canceled.isCancel)
        assertFalse(canceled.shouldDisableRegistration)

        val negativeButton = BiometricAuthHelper.mapAuthErrorCode(BiometricPrompt.ERROR_NEGATIVE_BUTTON)
        assertEquals(BiometricAuthHelper.CODE_NEGATIVE_BUTTON, negativeButton.code)
        assertTrue(negativeButton.isCancel)
        assertFalse(negativeButton.shouldDisableRegistration)

        val lockout = BiometricAuthHelper.mapAuthErrorCode(BiometricPrompt.ERROR_LOCKOUT)
        assertEquals(BiometricAuthHelper.CODE_LOCKOUT, lockout.code)
        assertFalse(lockout.isCancel)
        assertFalse(lockout.shouldDisableRegistration)

        val lockoutPermanent = BiometricAuthHelper.mapAuthErrorCode(BiometricPrompt.ERROR_LOCKOUT_PERMANENT)
        assertEquals(BiometricAuthHelper.CODE_LOCKOUT_PERMANENT, lockoutPermanent.code)
        assertFalse(lockoutPermanent.isCancel)
        assertFalse(lockoutPermanent.shouldDisableRegistration)

        val noBiometrics = BiometricAuthHelper.mapAuthErrorCode(BiometricPrompt.ERROR_NO_BIOMETRICS)
        assertEquals(BiometricAuthHelper.CODE_NOT_ENROLLED, noBiometrics.code)
        assertFalse(noBiometrics.isCancel)
        assertTrue(noBiometrics.shouldDisableRegistration)

        val hwNotPresent = BiometricAuthHelper.mapAuthErrorCode(BiometricPrompt.ERROR_HW_NOT_PRESENT)
        assertEquals(BiometricAuthHelper.CODE_NO_HARDWARE, hwNotPresent.code)
        assertFalse(hwNotPresent.isCancel)
        assertTrue(hwNotPresent.shouldDisableRegistration)

        val hwUnavailable = BiometricAuthHelper.mapAuthErrorCode(BiometricPrompt.ERROR_HW_UNAVAILABLE)
        assertEquals(BiometricAuthHelper.CODE_HW_UNAVAILABLE, hwUnavailable.code)
        assertFalse(hwUnavailable.isCancel)
        assertFalse(hwUnavailable.shouldDisableRegistration)

        val securityUpdate = BiometricAuthHelper.mapAuthErrorCode(BiometricPrompt.ERROR_SECURITY_UPDATE_REQUIRED)
        assertEquals(BiometricAuthHelper.CODE_SECURITY_UPDATE_REQUIRED, securityUpdate.code)
        assertFalse(securityUpdate.isCancel)
        assertFalse(securityUpdate.shouldDisableRegistration)

        val unknown = BiometricAuthHelper.mapAuthErrorCode(BiometricPrompt.ERROR_VENDOR)
        assertEquals(BiometricAuthHelper.CODE_UNKNOWN, unknown.code)
        assertFalse(unknown.isCancel)
        assertFalse(unknown.shouldDisableRegistration)
    }

    @Test
    fun `resolvePromptTexts sanitizes blank values with safe defaults`() {
        val custom = BiometricAuthHelper.resolvePromptTexts(
            title = "  Tasket Lock  ",
            subtitle = "  指紋で解除  ",
            negativeButtonText = "  PINコードを使用  ",
        )
        assertEquals("Tasket Lock", custom.title)
        assertEquals("指紋で解除", custom.subtitle)
        assertEquals("PINコードを使用", custom.negativeButtonText)

        val blanks = BiometricAuthHelper.resolvePromptTexts(
            title = "   ",
            subtitle = "   ",
            negativeButtonText = "",
        )
        assertEquals(BiometricAuthHelper.DEFAULT_TITLE, blanks.title)
        assertNull(blanks.subtitle)
        assertEquals(BiometricAuthHelper.DEFAULT_NEGATIVE_BUTTON_TEXT, blanks.negativeButtonText)

        val nulls = BiometricAuthHelper.resolvePromptTexts(null, null, null)
        assertEquals(BiometricAuthHelper.DEFAULT_TITLE, nulls.title)
        assertNull(nulls.subtitle)
        assertEquals(BiometricAuthHelper.DEFAULT_NEGATIVE_BUTTON_TEXT, nulls.negativeButtonText)
    }

    @Test
    fun `canShowBiometricPrompt requires resumed non-finishing non-destroyed activity without saved state`() {
        assertTrue(
            BiometricAuthHelper.canShowBiometricPrompt(
                isFinishing = false,
                isDestroyed = false,
                isStateSaved = false,
                isAtLeastResumed = true,
            ),
        )
        assertFalse(
            BiometricAuthHelper.canShowBiometricPrompt(
                isFinishing = false,
                isDestroyed = false,
                isStateSaved = true,
                isAtLeastResumed = true,
            ),
        )
        assertFalse(
            BiometricAuthHelper.canShowBiometricPrompt(
                isFinishing = false,
                isDestroyed = false,
                isStateSaved = false,
                isAtLeastResumed = false,
            ),
        )
        assertFalse(
            BiometricAuthHelper.canShowBiometricPrompt(
                isFinishing = true,
                isDestroyed = false,
                isStateSaved = false,
                isAtLeastResumed = true,
            ),
        )
        assertFalse(
            BiometricAuthHelper.canShowBiometricPrompt(
                isFinishing = false,
                isDestroyed = true,
                isStateSaved = false,
                isAtLeastResumed = true,
            ),
        )
    }
}
