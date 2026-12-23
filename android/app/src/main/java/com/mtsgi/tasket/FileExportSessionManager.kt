package com.mtsgi.tasket

import java.io.BufferedOutputStream
import java.io.OutputStream
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * 大容量ファイル（.json.gz / .json 等）のチャンク分割書き出しセッションを管理する純JVMヘルパー。
 * Capacitor Bridge に巨大な Base64 文字列を1回で載せずに済むよう、
 * 小さなチャンク単位（512 KiB 等）でデコード・逐次書き出しを行い、
 * 失敗・中断・破棄時は確実にストリーム解放と一時リソースの削除を実行する。
 */
class FileExportSessionManager {

    data class SessionHandle(
        val sessionId: String,
        val filename: String,
        val mimeType: String,
        val outputStream: BufferedOutputStream,
        val onCommit: () -> String,
        val onAbort: () -> Unit,
        var totalBytesWritten: Long = 0L,
    )

    private val sessions = ConcurrentHashMap<String, SessionHandle>()

    fun beginSession(
        filename: String,
        mimeType: String,
        rawOutputStream: OutputStream,
        onCommit: () -> String,
        onAbort: () -> Unit,
    ): String {
        val sessionId = UUID.randomUUID().toString()
        val handle = SessionHandle(
            sessionId = sessionId,
            filename = filename,
            mimeType = mimeType,
            outputStream = BufferedOutputStream(rawOutputStream, 64 * 1024),
            onCommit = onCommit,
            onAbort = onAbort,
        )
        sessions[sessionId] = handle
        return sessionId
    }

    fun writeChunkBase64(sessionId: String, chunkBase64: String): Long {
        val handle = sessions[sessionId]
            ?: throw IllegalStateException("Export session not found: $sessionId")
        val bytes = decodeBase64(chunkBase64)
        synchronized(handle) {
            if (sessions[sessionId] !== handle) {
                throw IllegalStateException("Export session already closed: $sessionId")
            }
            if (bytes.isNotEmpty()) {
                handle.outputStream.write(bytes)
                handle.totalBytesWritten += bytes.size.toLong()
            }
            return handle.totalBytesWritten
        }
    }

    fun finishSession(sessionId: String): Pair<String, Long> {
        val handle = sessions.remove(sessionId)
            ?: throw IllegalStateException("Export session not found: $sessionId")
        synchronized(handle) {
            return try {
                handle.outputStream.flush()
                handle.outputStream.close()
                val uri = handle.onCommit()
                uri to handle.totalBytesWritten
            } catch (e: Exception) {
                runCatching { handle.outputStream.close() }
                runCatching { handle.onAbort() }
                throw e
            }
        }
    }

    fun abortSession(sessionId: String): Boolean {
        val handle = sessions.remove(sessionId) ?: return false
        synchronized(handle) {
            runCatching { handle.outputStream.close() }
            runCatching { handle.onAbort() }
        }
        return true
    }

    fun abortAll() {
        val ids = sessions.keys.toList()
        for (id in ids) {
            abortSession(id)
        }
    }

    fun activeSessionCount(): Int = sessions.size

    companion object {
        internal fun decodeBase64(base64: String): ByteArray {
            if (base64.isEmpty()) return ByteArray(0)
            return Base64.getMimeDecoder().decode(base64)
        }
    }
}
