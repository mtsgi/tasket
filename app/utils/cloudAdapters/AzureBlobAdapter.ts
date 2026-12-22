/**
 * Azure Blob Storageアダプター
 * Azure Blob Storage APIを使用したバックアップ・復元機能
 *
 * - 全リクエストに x-ms-version: 2023-11-03 を明示し、旧既定 API の 64 MiB 上限を回避
 * - 100 MiB 以下: 単一 Put Blob
 * - 100 MiB 超: 決定論的固定長 blockId による冪等 Put Block（16 MiB 単位）+ Put Block List コミット
 */
import { BaseCloudAdapter } from './BaseCloudAdapter'
import {
  CHUNK_TRANSFER_TIMEOUT_MS,
  computeUploadTimeoutMs,
  createTimedAbortSignal,
  DEFAULT_BASE_DELAY_MS,
  DOWNLOAD_IDLE_TIMEOUT_MS,
  fetchTextWithRetry,
  fetchWithRetry,
  METADATA_TIMEOUT_MS,
  readResponseTextWithTimeout,
  responseToDownloadResult,
} from './httpRetry'
import type { CloudBackupConfig, CloudDownloadResult, CloudTransferOptions, CloudUploadPayload } from '~/types/cloudBackup'
import { throwIfAborted } from '~/utils/backupCodec'
import { decrypt } from '~/utils/encryption'

export const AZURE_API_VERSION = '2023-11-03'
export const AZURE_SINGLE_UPLOAD_LIMIT = 100 * 1024 * 1024
export const AZURE_BLOCK_SIZE = 16 * 1024 * 1024

function formatBlockId(index: number): string {
  // Azure Blob の制約: 同一 Blob 内の全 blockId は Base64 前の長さを完全に揃える必要がある
  return btoa(`blk-${String(index).padStart(6, '0')}`)
}

export interface AzureBlobAdapterOptions {
  singleUploadLimit?: number
  blockSize?: number
  uploadTimeoutMs?: number
  chunkTimeoutMs?: number
  downloadIdleTimeoutMs?: number
  metadataTimeoutMs?: number
  baseDelayMs?: number
}

export class AzureBlobAdapter extends BaseCloudAdapter {
  private config: CloudBackupConfig
  private readonly singleUploadLimit: number
  private readonly blockSize: number
  private readonly uploadTimeoutMs?: number
  private readonly chunkTimeoutMs: number
  private readonly downloadIdleTimeoutMs: number
  private readonly metadataTimeoutMs: number
  private readonly baseDelayMs: number

  constructor(
    config: CloudBackupConfig,
    options: AzureBlobAdapterOptions = {},
  ) {
    super()
    this.config = config
    this.singleUploadLimit = options.singleUploadLimit ?? AZURE_SINGLE_UPLOAD_LIMIT
    this.blockSize = options.blockSize ?? AZURE_BLOCK_SIZE
    this.uploadTimeoutMs = options.uploadTimeoutMs
    this.chunkTimeoutMs = options.chunkTimeoutMs ?? CHUNK_TRANSFER_TIMEOUT_MS
    this.downloadIdleTimeoutMs = options.downloadIdleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS
    this.metadataTimeoutMs = options.metadataTimeoutMs ?? METADATA_TIMEOUT_MS
    this.baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
  }

  /**
   * SASトークンを取得
   */
  private async getSASToken(): Promise<string> {
    const raw = this.config.secretAccessKey ? await decrypt(this.config.secretAccessKey) : ''
    const token = raw.replace(/^\?/, '')
    if (!token) {
      throw new Error('SASトークンが設定されていません')
    }
    return token
  }

  /**
   * ストレージアカウント名を取得
   */
  private async getAccountName(): Promise<string> {
    const accountName = this.config.accessKeyId ? await decrypt(this.config.accessKeyId) : ''
    if (!accountName) {
      throw new Error('ストレージアカウント名が設定されていません')
    }
    return accountName
  }

  /**
   * バイナリバックアップをアップロード
   */
  async upload(payload: CloudUploadPayload, options: CloudTransferOptions = {}): Promise<string> {
    const accountName = await this.getAccountName()
    const sasToken = await this.getSASToken()
    const containerName = this.config.bucket || 'tasket-backups'
    const blobName = `backups/${payload.filename}`
    const baseUrl = `https://${accountName}.blob.core.windows.net/${containerName}/${blobName}?${sasToken}`

    if (payload.size <= this.singleUploadLimit) {
      const uploadTimeoutMs = this.uploadTimeoutMs ?? computeUploadTimeoutMs(payload.size)
      const response = await fetchTextWithRetry(
        timedSignal => fetch(baseUrl, {
          method: 'PUT',
          headers: {
            'x-ms-version': AZURE_API_VERSION,
            'x-ms-blob-type': 'BlockBlob',
            'Content-Type': payload.contentType,
          },
          body: payload.blob,
          signal: timedSignal,
        }),
        { signal: options.signal, timeoutMs: uploadTimeoutMs, baseDelayMs: this.baseDelayMs },
      )

      if (!response.ok) {
        throw new Error(`アップロードに失敗しました: ${response.status} ${response.text}`)
      }

      return blobName
    }

    // 100 MiB 超: 決定論的 blockId による冪等 Put Block + Put Block List
    const blockIds: string[] = []
    let offset = 0
    let blockIndex = 0

    while (offset < payload.size) {
      throwIfAborted(options.signal)
      const end = Math.min(offset + this.blockSize, payload.size)
      const chunk = payload.blob.slice(offset, end)
      const blockId = formatBlockId(blockIndex)
      const blockUrl = `${baseUrl}&comp=block&blockid=${encodeURIComponent(blockId)}`

      const blockResponse = await fetchTextWithRetry(
        timedSignal => fetch(blockUrl, {
          method: 'PUT',
          headers: {
            'x-ms-version': AZURE_API_VERSION,
            'Content-Type': 'application/octet-stream',
          },
          body: chunk,
          signal: timedSignal,
        }),
        { signal: options.signal, timeoutMs: this.chunkTimeoutMs, baseDelayMs: this.baseDelayMs },
      )

      if (!blockResponse.ok) {
        throw new Error(`ブロックのアップロードに失敗しました: ${blockResponse.status} ${blockResponse.text}`)
      }

      blockIds.push(blockId)
      offset = end
      blockIndex += 1
      options.onProgress?.(offset, payload.size)
    }

    // Put Block List で原子的コミット（同一 blockId 配列での再送は冪等）
    throwIfAborted(options.signal)
    const blockListXml = `<?xml version="1.0" encoding="utf-8"?><BlockList>${blockIds.map(id => `<Latest>${id}</Latest>`).join('')}</BlockList>`
    const commitUrl = `${baseUrl}&comp=blocklist`

    const commitResponse = await fetchTextWithRetry(
      timedSignal => fetch(commitUrl, {
        method: 'PUT',
        headers: {
          'x-ms-version': AZURE_API_VERSION,
          'Content-Type': 'application/xml; charset=utf-8',
          'x-ms-blob-content-type': payload.contentType,
        },
        body: blockListXml,
        signal: timedSignal,
      }),
      { signal: options.signal, timeoutMs: this.metadataTimeoutMs, baseDelayMs: this.baseDelayMs },
    )

    if (!commitResponse.ok) {
      throw new Error(`ブロックリストの確定に失敗しました: ${commitResponse.status} ${commitResponse.text}`)
    }

    return blobName
  }

  /**
   * データをストリームとしてダウンロード
   */
  async download(blobName: string, options: CloudTransferOptions = {}): Promise<CloudDownloadResult> {
    const accountName = await this.getAccountName()
    const sasToken = await this.getSASToken()
    const containerName = this.config.bucket || 'tasket-backups'

    const url = `https://${accountName}.blob.core.windows.net/${containerName}/${blobName}?${sasToken}`

    const response = await fetchWithRetry(
      timedSignal => fetch(url, {
        method: 'GET',
        headers: {
          'x-ms-version': AZURE_API_VERSION,
        },
        signal: timedSignal,
      }),
      { signal: options.signal, timeoutMs: this.downloadIdleTimeoutMs, baseDelayMs: this.baseDelayMs },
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
    const accountName = await this.getAccountName()
    const sasToken = await this.getSASToken()
    const containerName = this.config.bucket || 'tasket-backups'

    const url = `https://${accountName}.blob.core.windows.net/${containerName}?${sasToken}&restype=container&comp=list&prefix=backups/`

    const response = await fetchTextWithRetry(
      timedSignal => fetch(url, {
        method: 'GET',
        headers: {
          'x-ms-version': AZURE_API_VERSION,
        },
        signal: timedSignal,
      }),
      { timeoutMs: this.metadataTimeoutMs, baseDelayMs: this.baseDelayMs },
    )

    if (!response.ok) {
      throw new Error(`リスト取得に失敗しました: ${response.status} ${response.text}`)
    }

    const xml = response.text

    // XMLをパース
    const parser = new DOMParser()
    const doc = parser.parseFromString(xml, 'text/xml')

    // パースエラーをチェック
    const parserError = doc.querySelector('parsererror')
    if (parserError) {
      throw new Error('XMLパースエラー: ' + parserError.textContent)
    }

    const blobs = doc.getElementsByTagName('Blob')
    const files: Array<{ path: string, size: number, lastModified: Date }> = []

    for (let i = 0; i < blobs.length; i++) {
      const blob = blobs[i]
      if (!blob) continue

      const nameElement = blob.getElementsByTagName('Name')[0]
      const propertiesElement = blob.getElementsByTagName('Properties')[0]

      if (nameElement && propertiesElement) {
        const sizeElement = propertiesElement.getElementsByTagName('Content-Length')[0]
        const modifiedElement = propertiesElement.getElementsByTagName('Last-Modified')[0]

        const name = nameElement.textContent || ''
        const size = sizeElement ? parseInt(sizeElement.textContent || '0', 10) : 0
        const lastModified = modifiedElement ? new Date(modifiedElement.textContent || '') : new Date()

        // 有効なデータのみ追加
        if (name && !isNaN(size) && !isNaN(lastModified.getTime())) {
          files.push({
            path: name,
            size,
            lastModified,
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
      const accountName = await this.getAccountName()
      const sasToken = await this.getSASToken()
      const containerName = this.config.bucket || 'tasket-backups'

      // コンテナのプロパティを取得して接続確認
      const url = `https://${accountName}.blob.core.windows.net/${containerName}?${sasToken}&restype=container`

      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'x-ms-version': AZURE_API_VERSION,
        },
        signal: timed.signal,
      })
      await response.body?.cancel().catch(() => {})

      return response.ok || response.status === 404 // コンテナが存在しなくても接続は成功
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
