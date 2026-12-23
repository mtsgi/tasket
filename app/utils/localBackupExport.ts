/**
 * ローカルバックアップ出力ユーティリティ（Web/PWA と Android ネイティブの共通オーケストレーション）
 */
import { createBackupSnapshotBlobParts } from '~/utils/backupData'
import {
  encodeBackupPartsToBlob,
  encodeBackupPartsToStream,
  resolveExportFormat,
  throwIfAborted,
  type BackupFormat,
  type BackupProgress,
} from '~/utils/backupCodec'
import { exportStreamOnAndroid, isAndroidNativeApp } from '~/utils/healthConnect'

const OBJECT_URL_REVOKE_DELAY_MS = 60_000

export interface LocalBackupExportResult {
  filename: string
  format: BackupFormat
  fellBackFromGzip: boolean
  itemCount: number
  uncompressedBytes: number
  exportedBytes: number
}

/**
 * Web/PWA および Android ネイティブ環境でローカルバックアップを出力する。
 * - Android ネイティブ: 圧縮ストリーム出力を保持せず 512 KiB チャンク単位で直接ネイティブ保存
 * - Web/PWA: 最終 Blob から ObjectURL を生成してダウンロードし、モバイル大容量DL向けに 60 秒遅延解放する
 */
export async function exportLocalBackup(options: {
  preferredFormat: BackupFormat
  signal?: AbortSignal
  onProgress?: (progress: BackupProgress) => void
}): Promise<LocalBackupExportResult> {
  const { preferredFormat, signal, onProgress } = options
  throwIfAborted(signal)

  const snapshot = await createBackupSnapshotBlobParts({
    signal,
    onProgress,
  })

  const dateStamp = new Date().toISOString().split('T')[0]

  if (isAndroidNativeApp()) {
    const resolved = resolveExportFormat(preferredFormat)
    const encodedStream = encodeBackupPartsToStream(
      snapshot.blobParts,
      { uncompressedBytes: snapshot.uncompressedBytes },
      {
        format: resolved.format,
        signal,
        onProgress,
      },
    )
    const filename = `tasket-backup-${dateStamp}${encodedStream.extension}`
    const totalBytes = encodedStream.format === 'json' ? snapshot.uncompressedBytes : undefined

    const androidResult = await exportStreamOnAndroid(
      filename,
      encodedStream.contentType,
      encodedStream.stream,
      {
        totalBytes,
        signal,
        onProgress,
      },
    )

    return {
      filename,
      format: encodedStream.format,
      fellBackFromGzip: encodedStream.fellBackFromGzip,
      itemCount: snapshot.itemCount,
      uncompressedBytes: snapshot.uncompressedBytes,
      exportedBytes: androidResult.bytesWritten,
    }
  }

  const encoded = await encodeBackupPartsToBlob(
    snapshot.blobParts,
    { uncompressedBytes: snapshot.uncompressedBytes, itemCount: snapshot.itemCount },
    {
      format: preferredFormat,
      signal,
      onProgress,
    },
  )

  throwIfAborted(signal)
  onProgress?.({ stage: 'saving', indeterminate: true, totalBytes: encoded.byteSize })

  const filename = `tasket-backup-${dateStamp}${encoded.extension}`
  const url = URL.createObjectURL(encoded.blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)

  // モバイル環境での大容量ダウンロード開始前に ObjectURL が失効するのを防ぐため遅延解放する
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, OBJECT_URL_REVOKE_DELAY_MS)

  return {
    filename,
    format: encoded.format,
    fellBackFromGzip: encoded.fellBackFromGzip,
    itemCount: encoded.itemCount,
    uncompressedBytes: encoded.uncompressedByteSize,
    exportedBytes: encoded.byteSize,
  }
}
