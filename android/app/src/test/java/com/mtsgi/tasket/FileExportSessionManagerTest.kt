package com.mtsgi.tasket

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Base64
import java.util.zip.GZIPOutputStream

class FileExportSessionManagerTest {

    @Test
    fun chunkedBinaryGzipRoundTripMatchesOriginalBytes() {
        val manager = FileExportSessionManager()
        val rawPayload = """{"version":10,"items":[{"id":"1","title":"テスト🍱"}]}""".toByteArray(Charsets.UTF_8)
        val gzipOut = ByteArrayOutputStream()
        GZIPOutputStream(gzipOut).use { it.write(rawPayload) }
        val expectedBytes = gzipOut.toByteArray()

        val tempFile = File.createTempFile("tasket-export-test", ".json.gz")
        var committed = false
        var aborted = false
        try {
            val sessionId = manager.beginSession(
                filename = tempFile.name,
                mimeType = "application/gzip",
                rawOutputStream = tempFile.outputStream(),
                onCommit = {
                    committed = true
                    tempFile.toURI().toString()
                },
                onAbort = {
                    aborted = true
                    tempFile.delete()
                },
            )
            assertEquals(1, manager.activeSessionCount())

            // 17 バイトずつ複数チャンクに分割して Base64 転送
            var offset = 0
            while (offset < expectedBytes.size) {
                val end = minOf(offset + 17, expectedBytes.size)
                val chunk = expectedBytes.copyOfRange(offset, end)
                val encoded = Base64.getEncoder().encodeToString(chunk)
                manager.writeChunkBase64(sessionId, encoded)
                offset = end
            }

            val (uri, totalBytes) = manager.finishSession(sessionId)
            assertTrue(committed)
            assertFalse(aborted)
            assertEquals(tempFile.toURI().toString(), uri)
            assertEquals(expectedBytes.size.toLong(), totalBytes)
            assertEquals(0, manager.activeSessionCount())
            assertArrayEquals(expectedBytes, tempFile.readBytes())
        } finally {
            tempFile.delete()
        }
    }

    @Test
    fun abortSessionClosesStreamAndDeletesPendingFile() {
        val manager = FileExportSessionManager()
        val tempFile = File.createTempFile("tasket-abort-test", ".json.gz")
        var aborted = false
        try {
            val sessionId = manager.beginSession(
                filename = tempFile.name,
                mimeType = "application/gzip",
                rawOutputStream = tempFile.outputStream(),
                onCommit = { tempFile.toURI().toString() },
                onAbort = {
                    aborted = true
                    tempFile.delete()
                },
            )
            manager.writeChunkBase64(sessionId, Base64.getEncoder().encodeToString(byteArrayOf(0x1f, 0x8b.toByte())))

            assertTrue(manager.abortSession(sessionId))
            assertTrue(aborted)
            assertFalse(tempFile.exists())
            assertEquals(0, manager.activeSessionCount())
            assertFalse(manager.abortSession(sessionId))
        } finally {
            tempFile.delete()
        }
    }

    @Test
    fun abortAllCleansUpAllActiveSessionsOnDestroy() {
        val manager = FileExportSessionManager()
        val abortedIds = mutableListOf<Int>()
        for (i in 1..3) {
            manager.beginSession(
                filename = "test-$i.json.gz",
                mimeType = "application/gzip",
                rawOutputStream = ByteArrayOutputStream(),
                onCommit = { "uri-$i" },
                onAbort = { abortedIds.add(i) },
            )
        }
        assertEquals(3, manager.activeSessionCount())
        manager.abortAll()
        assertEquals(0, manager.activeSessionCount())
        assertEquals(3, abortedIds.size)
    }
}
