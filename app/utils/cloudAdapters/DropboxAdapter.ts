/**
 * Dropboxストレージアダプター
 * Dropbox APIを使用したバックアップ・復元機能
 *
 * - 100 MiB 以下: /2/files/upload（mode: 'overwrite', autorename: false で冪等化）
 * - 100 MiB 超: Upload Session API（start -> 32 MiB append_v2 -> finish）で 150 MB 単一上限を回避
 *   - append_v2 で応答消失後の 409 incorrect_offset 受信時は correct_offset を厳密照合して前進復旧
 *   - finish で応答消失（ネットワーク断・5xx・409 closed）時は /2/files/get_metadata で
 *     path・size・content_hash を照合し、重複アップロードおよび誤失敗を防止
 */
import { BaseCloudAdapter } from './BaseCloudAdapter'
import {
  CHUNK_TRANSFER_TIMEOUT_MS,
  CloudTimeoutError,
  computeUploadTimeoutMs,
  createTimedAbortSignal,
  DEFAULT_BASE_DELAY_MS,
  DEFAULT_MAX_RETRIES,
  DOWNLOAD_IDLE_TIMEOUT_MS,
  fetchTextWithRetry,
  fetchWithRetry,
  isCloudTimeoutError,
  isRetryableHttpStatus,
  METADATA_TIMEOUT_MS,
  readResponseBodyText,
  readResponseTextWithTimeout,
  responseToDownloadResult,
  sleepWithAbort,
} from './httpRetry'
import type { CloudBackupConfig, CloudDownloadResult, CloudTransferOptions, CloudUploadPayload } from '~/types/cloudBackup'
import { isBackupAbortError, throwIfAborted } from '~/utils/backupCodec'
import { decrypt } from '~/utils/encryption'

export const DROPBOX_SINGLE_UPLOAD_LIMIT = 100 * 1024 * 1024
export const DROPBOX_SESSION_CHUNK_SIZE = 32 * 1024 * 1024
const DROPBOX_CONTENT_HASH_BLOCK_SIZE = 4 * 1024 * 1024

interface DropboxMetadataResponse {
  path_display?: string
  size?: number
  content_hash?: string
}

/**
 * Dropbox API の content_hash（4 MiB ブロックごとの SHA-256 を連結して再 SHA-256）を
 * 低メモリ（4 MiB 単位スライス）で算出する。
 */
export async function computeDropboxContentHash(blob: Blob, signal?: AbortSignal): Promise<string> {
  const blockHashes: Uint8Array[] = []
  let offset = 0

  if (blob.size === 0) {
    const emptyHash = await crypto.subtle.digest('SHA-256', new Uint8Array(0))
    return Array.from(new Uint8Array(emptyHash)).map(b => b.toString(16).padStart(2, '0')).join('')
  }

  while (offset < blob.size) {
    throwIfAborted(signal)
    const slice = blob.slice(offset, Math.min(offset + DROPBOX_CONTENT_HASH_BLOCK_SIZE, blob.size))
    const buffer = await slice.arrayBuffer()
    const hash = await crypto.subtle.digest('SHA-256', buffer)
    blockHashes.push(new Uint8Array(hash))
    offset += DROPBOX_CONTENT_HASH_BLOCK_SIZE
  }

  const combined = new Uint8Array(blockHashes.length * 32)
  for (let i = 0; i < blockHashes.length; i++) {
    combined.set(blockHashes[i]!, i * 32)
  }
  const finalHash = await crypto.subtle.digest('SHA-256', combined)
  return Array.from(new Uint8Array(finalHash)).map(b => b.toString(16).padStart(2, '0')).join('')
}

function extractIncorrectOffset(errorBody: string): number | undefined {
  try {
    const parsed = JSON.parse(errorBody) as Record<string, unknown>
    const err = parsed.error as Record<string, unknown> | undefined
    if (!err) return undefined

    if (err['.tag'] === 'incorrect_offset' && typeof err.correct_offset === 'number') {
      return err.correct_offset
    }
    const nested = err.incorrect_offset as Record<string, unknown> | undefined
    if (nested && typeof nested.correct_offset === 'number') {
      return nested.correct_offset
    }
    const lookupFailed = err.lookup_failed as Record<string, unknown> | undefined
    if (lookupFailed && lookupFailed['.tag'] === 'incorrect_offset' && typeof lookupFailed.correct_offset === 'number') {
      return lookupFailed.correct_offset
    }
  }
  catch {
    // JSON でないエラーは無視
  }
  return undefined
}

function isSessionClosedError(errorBody: string): boolean {
  return /"closed"/.test(errorBody)
}

export interface DropboxAdapterOptions {
  singleUploadLimit?: number
  chunkSize?: number
  uploadTimeoutMs?: number
  chunkTimeoutMs?: number
  downloadIdleTimeoutMs?: number
  metadataTimeoutMs?: number
  baseDelayMs?: number
}

export class DropboxAdapter extends BaseCloudAdapter {
  private config: CloudBackupConfig
  private readonly singleUploadLimit: number
  private readonly chunkSize: number
  private readonly uploadTimeoutMs?: number
  private readonly chunkTimeoutMs: number
  private readonly downloadIdleTimeoutMs: number
  private readonly metadataTimeoutMs: number
  private readonly baseDelayMs: number

  constructor(
    config: CloudBackupConfig,
    options: DropboxAdapterOptions = {},
  ) {
    super()
    this.config = config
    this.singleUploadLimit = options.singleUploadLimit ?? DROPBOX_SINGLE_UPLOAD_LIMIT
    this.chunkSize = options.chunkSize ?? DROPBOX_SESSION_CHUNK_SIZE
    this.uploadTimeoutMs = options.uploadTimeoutMs
    this.chunkTimeoutMs = options.chunkTimeoutMs ?? CHUNK_TRANSFER_TIMEOUT_MS
    this.downloadIdleTimeoutMs = options.downloadIdleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS
    this.metadataTimeoutMs = options.metadataTimeoutMs ?? METADATA_TIMEOUT_MS
    this.baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
  }

  /**
   * アクセストークンを取得
   */
  private async getAccessToken(): Promise<string> {
    const token = this.config.accessKeyId ? await decrypt(this.config.accessKeyId) : ''
    if (!token) {
      throw new Error('アクセストークンが設定されていません')
    }
    return token
  }

  /**
   * 指定パスのメタデータを取得してアップロード完了を照合する
   */
  private async getMetadataIfExists(
    accessToken: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<DropboxMetadataResponse | null> {
    try {
      const response = await fetchTextWithRetry(
        timedSignal => fetch('https://api.dropboxapi.com/2/files/get_metadata', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ path }),
          signal: timedSignal,
        }),
        {
          maxRetries: 2,
          baseDelayMs: this.baseDelayMs,
          timeoutMs: this.metadataTimeoutMs,
          signal,
        },
      )
      if (!response.ok) return null
      return JSON.parse(response.text) as DropboxMetadataResponse
    }
    catch (error) {
      if ((isBackupAbortError(error) || signal?.aborted) && !isCloudTimeoutError(error)) {
        throw error
      }
      return null
    }
  }

  /**
   * 単一リクエストアップロード（100 MiB 以下）
   */
  private async uploadSingle(
    accessToken: string,
    path: string,
    payload: CloudUploadPayload,
    options: CloudTransferOptions,
  ): Promise<string> {
    const uploadTimeoutMs = this.uploadTimeoutMs ?? computeUploadTimeoutMs(payload.size)
    const response = await fetchTextWithRetry(
      timedSignal => fetch('https://content.dropboxapi.com/2/files/upload', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': JSON.stringify({
            path,
            mode: 'overwrite',
            autorename: false,
            mute: false,
          }),
        },
        body: payload.blob,
        signal: timedSignal,
      }),
      {
        baseDelayMs: this.baseDelayMs,
        timeoutMs: uploadTimeoutMs,
        signal: options.signal,
      },
    )

    if (!response.ok) {
      throw new Error(`アップロードに失敗しました: ${response.status} ${response.text}`)
    }

    const result = JSON.parse(response.text) as DropboxMetadataResponse
    return result.path_display || path
  }

  /**
   * Upload Session API による分割アップロード（100 MiB 超）
   */
  private async uploadWithSession(
    accessToken: string,
    path: string,
    payload: CloudUploadPayload,
    options: CloudTransferOptions,
  ): Promise<string> {
    const totalSize = payload.size
    const firstChunkEnd = Math.min(this.chunkSize, totalSize)
    const firstChunk = payload.blob.slice(0, firstChunkEnd)

    // 1. セッション開始（初回チャンク同時送信）
    const startResponse = await fetchTextWithRetry(
      timedSignal => fetch('https://content.dropboxapi.com/2/files/upload_session/start', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': JSON.stringify({ close: false }),
        },
        body: firstChunk,
        signal: timedSignal,
      }),
      {
        baseDelayMs: this.baseDelayMs,
        timeoutMs: this.chunkTimeoutMs,
        signal: options.signal,
      },
    )

    if (!startResponse.ok) {
      throw new Error(`アップロードセッション開始に失敗しました: ${startResponse.status} ${startResponse.text}`)
    }

    const startResult = JSON.parse(startResponse.text) as { session_id?: string }
    const sessionId = startResult.session_id
    if (!sessionId) {
      throw new Error('Dropbox セッションIDを取得できませんでした')
    }

    let offset = firstChunkEnd
    options.onProgress?.(offset, totalSize)

    // 2. 中間チャンクを 32 MiB 単位で送信（最終チャンクは finish と同時に送信）
    while (totalSize - offset > this.chunkSize) {
      throwIfAborted(options.signal)
      const chunkEnd = offset + this.chunkSize
      const chunk = payload.blob.slice(offset, chunkEnd)
      const expectedNextOffset = chunkEnd

      let chunkAccepted = false
      let lastError: unknown

      for (let attempt = 0; attempt <= DEFAULT_MAX_RETRIES; attempt++) {
        throwIfAborted(options.signal)
        const timed = createTimedAbortSignal(this.chunkTimeoutMs, options.signal)
        try {
          const appendRes = await fetch('https://content.dropboxapi.com/2/files/upload_session/append_v2', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${accessToken}`,
              'Content-Type': 'application/octet-stream',
              'Dropbox-API-Arg': JSON.stringify({
                cursor: { session_id: sessionId, offset },
                close: false,
              }),
            },
            body: chunk,
            signal: timed.signal,
          })

          // 本文の受信完了までタイムアウトおよび AbortSignal 制御を維持する
          const responseText = await readResponseBodyText(
            appendRes,
            timed,
            options.signal,
            `${this.chunkTimeoutMs}ms`,
          )
          timed.cleanup()

          if (appendRes.ok) {
            chunkAccepted = true
            break
          }

          // 応答消失後の再送でサーバー側が既に直前チャンクを受理していた場合の復旧
          if (appendRes.status === 409) {
            const correctOffset = extractIncorrectOffset(responseText)
            if (correctOffset === expectedNextOffset) {
              chunkAccepted = true
              break
            }
            throw new Error(`アップロードオフセットが一致しません（期待: ${expectedNextOffset}, サーバー: ${correctOffset ?? '不明'}）`)
          }

          if (!isRetryableHttpStatus(appendRes.status) || attempt >= DEFAULT_MAX_RETRIES) {
            throw new Error(`アップロードに失敗しました: ${appendRes.status} ${responseText}`)
          }

          await sleepWithAbort(this.baseDelayMs * (2 ** attempt), options.signal)
        }
        catch (error) {
          const wasTimeout = (timed.didTimeout() || isCloudTimeoutError(error)) && !options.signal?.aborted
          timed.cleanup()

          if (wasTimeout) {
            const timeoutError = isCloudTimeoutError(error) ? error : new CloudTimeoutError(`${this.chunkTimeoutMs}ms`)
            lastError = timeoutError
            if (attempt >= DEFAULT_MAX_RETRIES) {
              throw timeoutError
            }
            await sleepWithAbort(this.baseDelayMs * (2 ** attempt), options.signal)
            continue
          }

          if (isBackupAbortError(error) || options.signal?.aborted) {
            throw error
          }
          if (error instanceof Error && error.message.startsWith('アップロード')) {
            throw error
          }
          lastError = error
          if (attempt >= DEFAULT_MAX_RETRIES) {
            throw error
          }
          await sleepWithAbort(this.baseDelayMs * (2 ** attempt), options.signal)
        }
      }

      if (!chunkAccepted) {
        throw lastError ?? new Error('アップロードに失敗しました')
      }

      offset = expectedNextOffset
      options.onProgress?.(offset, totalSize)
    }

    // 3. 最終チャンク送信 + セッション完了（応答消失時の完了照合付き）
    throwIfAborted(options.signal)
    const finalChunk = payload.blob.slice(offset, totalSize)
    let expectedContentHash: string | undefined

    const verifyAlreadyCommitted = async (): Promise<string | null> => {
      const metadata = await this.getMetadataIfExists(accessToken, path, options.signal)
      if (!metadata || metadata.size !== totalSize) return null

      // 応答消失後の完了判定はファイルサイズと content_hash の双方一致を必須とする
      if (typeof metadata.content_hash !== 'string' || metadata.content_hash.length === 0) {
        return null
      }

      if (!expectedContentHash) {
        expectedContentHash = await computeDropboxContentHash(payload.blob, options.signal)
      }
      if (metadata.content_hash !== expectedContentHash) {
        return null
      }
      return metadata.path_display || path
    }

    let lastFinishError: unknown
    for (let attempt = 0; attempt <= DEFAULT_MAX_RETRIES; attempt++) {
      throwIfAborted(options.signal)
      const timed = createTimedAbortSignal(this.chunkTimeoutMs, options.signal)
      try {
        const finishRes = await fetch('https://content.dropboxapi.com/2/files/upload_session/finish', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/octet-stream',
            'Dropbox-API-Arg': JSON.stringify({
              cursor: { session_id: sessionId, offset },
              commit: {
                path,
                mode: 'overwrite',
                autorename: false,
                mute: false,
              },
            }),
          },
          body: finalChunk,
          signal: timed.signal,
        })

        // 完了応答（JSON またはエラー本文）の読み取り完了までタイムアウト・キャンセルを維持する
        const responseText = await readResponseBodyText(
          finishRes,
          timed,
          options.signal,
          `${this.chunkTimeoutMs}ms`,
        )
        timed.cleanup()

        if (finishRes.ok) {
          const result = JSON.parse(responseText) as DropboxMetadataResponse
          options.onProgress?.(totalSize, totalSize)
          return result.path_display || path
        }

        // 既に直前の finish がサーバー側で成功していた場合（409 closed / incorrect_offset）
        if (finishRes.status === 409 && (isSessionClosedError(responseText) || extractIncorrectOffset(responseText) === totalSize)) {
          const confirmedPath = await verifyAlreadyCommitted()
          if (confirmedPath) {
            options.onProgress?.(totalSize, totalSize)
            return confirmedPath
          }
          throw new Error(`アップロード完了処理に失敗しました: ${finishRes.status} ${responseText}`)
        }

        if (!isRetryableHttpStatus(finishRes.status) || attempt >= DEFAULT_MAX_RETRIES) {
          // 5xx で応答不明のまま上限に達した場合も最終確認
          if (isRetryableHttpStatus(finishRes.status)) {
            const confirmedPath = await verifyAlreadyCommitted()
            if (confirmedPath) {
              options.onProgress?.(totalSize, totalSize)
              return confirmedPath
            }
          }
          throw new Error(`アップロード完了処理に失敗しました: ${finishRes.status} ${responseText}`)
        }

        // リトライ前に既に完了していないかメタデータを確認（重複・無駄な再送を防止）
        const confirmedPath = await verifyAlreadyCommitted()
        if (confirmedPath) {
          options.onProgress?.(totalSize, totalSize)
          return confirmedPath
        }

        await sleepWithAbort(this.baseDelayMs * (2 ** attempt), options.signal)
      }
      catch (error) {
        const wasTimeout = (timed.didTimeout() || isCloudTimeoutError(error)) && !options.signal?.aborted
        timed.cleanup()

        if (!wasTimeout && (isBackupAbortError(error) || options.signal?.aborted)) {
          throw error
        }
        if (error instanceof Error && error.message.startsWith('アップロード完了処理に失敗しました')) {
          throw error
        }

        const effectiveError = wasTimeout
          ? (isCloudTimeoutError(error) ? error : new CloudTimeoutError(`${this.chunkTimeoutMs}ms`))
          : error
        lastFinishError = effectiveError

        // ネットワーク切断・タイムアウトによる応答消失時は再送前にメタデータで完了照合する
        const confirmedPath = await verifyAlreadyCommitted()
        if (confirmedPath) {
          options.onProgress?.(totalSize, totalSize)
          return confirmedPath
        }

        if (attempt >= DEFAULT_MAX_RETRIES) {
          throw effectiveError
        }
        await sleepWithAbort(this.baseDelayMs * (2 ** attempt), options.signal)
      }
    }

    throw lastFinishError ?? new Error('アップロード完了処理に失敗しました')
  }

  /**
   * バイナリバックアップをアップロード
   */
  async upload(payload: CloudUploadPayload, options: CloudTransferOptions = {}): Promise<string> {
    const accessToken = await this.getAccessToken()
    const path = `/tasket-backups/${payload.filename}`

    if (payload.size <= this.singleUploadLimit) {
      return await this.uploadSingle(accessToken, path, payload, options)
    }
    return await this.uploadWithSession(accessToken, path, payload, options)
  }

  /**
   * データをストリームとしてダウンロード
   */
  async download(path: string, options: CloudTransferOptions = {}): Promise<CloudDownloadResult> {
    const accessToken = await this.getAccessToken()

    const response = await fetchWithRetry(
      timedSignal => fetch('https://content.dropboxapi.com/2/files/download', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Dropbox-API-Arg': JSON.stringify({ path }),
        },
        signal: timedSignal,
      }),
      {
        baseDelayMs: this.baseDelayMs,
        timeoutMs: this.downloadIdleTimeoutMs,
        signal: options.signal,
      },
    )

    if (!response.ok) {
      const errorText = await readResponseTextWithTimeout(response, this.metadataTimeoutMs, options.signal)
      throw new Error(`ダウンロードに失敗しました: ${response.status} ${errorText}`)
    }

    return await responseToDownloadResult(response, {
      idleTimeoutMs: this.downloadIdleTimeoutMs,
      signal: options.signal,
    })
  }

  /**
   * バックアップファイルのリストを取得（.json および .json.gz 双方に対応）
   */
  async list(): Promise<Array<{ path: string, size: number, lastModified: Date }>> {
    const accessToken = await this.getAccessToken()

    const response = await fetchTextWithRetry(
      timedSignal => fetch('https://api.dropboxapi.com/2/files/list_folder', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          path: '/tasket-backups',
          recursive: false,
          include_deleted: false,
        }),
        signal: timedSignal,
      }),
      {
        baseDelayMs: this.baseDelayMs,
        timeoutMs: this.metadataTimeoutMs,
      },
    )

    if (!response.ok) {
      // フォルダが存在しない場合は空配列を返す
      if (response.status === 409) {
        return []
      }
      throw new Error(`リスト取得に失敗しました: ${response.status} ${response.text}`)
    }

    const data = JSON.parse(response.text) as {
      entries?: Array<{
        '.tag': string
        'path_display': string
        'size': number
        'server_modified': string
      }>
    }
    const files: Array<{ path: string, size: number, lastModified: Date }> = []

    if (data.entries) {
      for (const entry of data.entries) {
        if (entry['.tag'] === 'file') {
          files.push({
            path: entry.path_display,
            size: entry.size,
            lastModified: new Date(entry.server_modified),
          })
        }
      }
    }

    return files
  }

  /**
   * 接続テスト
   */
  async testConnection(): Promise<boolean> {
    const timed = createTimedAbortSignal(this.metadataTimeoutMs)
    try {
      const accessToken = await this.getAccessToken()

      // アカウント情報を取得して接続確認
      const response = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: timed.signal,
      })
      await response.body?.cancel().catch(() => {})

      return response.ok
    }
    catch (error) {
      console.error('接続テストに失敗しました:', error)
      return false
    }
    finally {
      timed.cleanup()
    }
  }
}
