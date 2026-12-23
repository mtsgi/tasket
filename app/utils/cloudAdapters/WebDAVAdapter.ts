/**
 * WebDAVストレージアダプター
 * Basic認証に対応したWebDAVストレージ（Nextcloud、ownCloud等）に対応
 *
 * - Content-Encoding は付与せずバイナリをそのまま PUT する
 * - 応答消失（ネットワーク断・タイムアウト等）時はサーバー側で保存が完了している可能性があるため
 *   誤削除を防ぐ目的で DELETE は送信しない。PUT 開始後にユーザーが明示的にキャンセル（options.signal.aborted）
 *   した場合のみ、当該アップロード固有のファイルに対してベストエフォートで DELETE クリーンアップを試みる。
 */
import { BaseCloudAdapter } from './BaseCloudAdapter'
import {
  computeUploadTimeoutMs,
  createTimedAbortSignal,
  DEFAULT_BASE_DELAY_MS,
  DOWNLOAD_IDLE_TIMEOUT_MS,
  fetchTextWithRetry,
  fetchWithRetry,
  isCloudTimeoutError,
  METADATA_TIMEOUT_MS,
  readResponseTextWithTimeout,
  responseToDownloadResult,
} from './httpRetry'
import type { CloudBackupConfig, CloudDownloadResult, CloudTransferOptions, CloudUploadPayload } from '~/types/cloudBackup'
import { isBackupAbortError } from '~/utils/backupCodec'
import { decrypt } from '~/utils/encryption'

export interface WebDAVAdapterOptions {
  uploadTimeoutMs?: number
  downloadIdleTimeoutMs?: number
  metadataTimeoutMs?: number
  baseDelayMs?: number
}

export class WebDAVAdapter extends BaseCloudAdapter {
  private config: CloudBackupConfig
  private readonly uploadTimeoutMs?: number
  private readonly downloadIdleTimeoutMs: number
  private readonly metadataTimeoutMs: number
  private readonly baseDelayMs: number

  constructor(
    config: CloudBackupConfig,
    options: WebDAVAdapterOptions = {},
  ) {
    super()
    this.config = config
    this.uploadTimeoutMs = options.uploadTimeoutMs
    this.downloadIdleTimeoutMs = options.downloadIdleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS
    this.metadataTimeoutMs = options.metadataTimeoutMs ?? METADATA_TIMEOUT_MS
    this.baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
  }

  /**
   * Basic認証ヘッダーを生成
   */
  private async getAuthHeader(): Promise<string> {
    const username = this.config.accessKeyId ? await decrypt(this.config.accessKeyId) : ''
    const password = this.config.secretAccessKey ? await decrypt(this.config.secretAccessKey) : ''

    if (!username || !password) {
      throw new Error('認証情報が設定されていません')
    }

    const credentials = btoa(`${username}:${password}`)
    return `Basic ${credentials}`
  }

  /**
   * WebDAVディレクトリを作成
   */
  private async ensureDirectory(url: string, authHeader: string, signal?: AbortSignal): Promise<void> {
    try {
      const checkResponse = await fetchTextWithRetry(
        timedSignal => fetch(url, {
          method: 'PROPFIND',
          headers: {
            Authorization: authHeader,
            Depth: '0',
          },
          signal: timedSignal,
        }),
        { signal, timeoutMs: this.metadataTimeoutMs, baseDelayMs: this.baseDelayMs },
      )

      if (checkResponse.status === 404) {
        const mkcolResponse = await fetchTextWithRetry(
          timedSignal => fetch(url, {
            method: 'MKCOL',
            headers: {
              Authorization: authHeader,
            },
            signal: timedSignal,
          }),
          { signal, timeoutMs: this.metadataTimeoutMs, baseDelayMs: this.baseDelayMs },
        )

        if (!mkcolResponse.ok && mkcolResponse.status !== 405) { // 405は既に存在する場合
          throw new Error(`ディレクトリの作成に失敗しました: ${mkcolResponse.status}`)
        }
      }
    }
    catch (error) {
      if ((isBackupAbortError(error) || signal?.aborted) && !isCloudTimeoutError(error)) {
        throw error
      }
      console.error('ディレクトリの作成/確認中にエラー:', error)
      // エラーは無視して続行（既に存在する可能性がある）
    }
  }

  private async tryDeleteOnUserCancel(fileUrl: string, authHeader: string): Promise<void> {
    const timed = createTimedAbortSignal(this.metadataTimeoutMs)
    try {
      const res = await fetch(fileUrl, {
        method: 'DELETE',
        headers: {
          Authorization: authHeader,
        },
        signal: timed.signal,
      })
      await res.body?.cancel().catch(() => {})
    }
    catch {
      // クリーンアップ失敗は元のキャンセルエラーを優先するため握り潰す
    }
    finally {
      timed.cleanup()
    }
  }

  /**
   * バイナリバックアップをアップロード
   */
  async upload(payload: CloudUploadPayload, options: CloudTransferOptions = {}): Promise<string> {
    const endpoint = this.config.endpoint
    if (!endpoint) {
      throw new Error('エンドポイントが設定されていません')
    }

    const authHeader = await this.getAuthHeader()

    // tasket-backupsディレクトリを確保
    const baseUrl = endpoint.endsWith('/') ? endpoint : `${endpoint}/`
    const dirUrl = `${baseUrl}tasket-backups`
    await this.ensureDirectory(dirUrl, authHeader, options.signal)

    // ファイルをアップロード（Content-Encoding は付けずバイナリとして保存）
    const fileUrl = `${dirUrl}/${payload.filename}`
    const uploadTimeoutMs = this.uploadTimeoutMs ?? computeUploadTimeoutMs(payload.size)
    let putDispatched = false
    let putSucceeded = false

    let response
    try {
      response = await fetchTextWithRetry(
        async (timedSignal) => {
          putDispatched = true
          const res = await fetch(fileUrl, {
            method: 'PUT',
            headers: {
              'Authorization': authHeader,
              'Content-Type': payload.contentType,
            },
            body: payload.blob,
            signal: timedSignal,
          })
          if (res.ok) {
            putSucceeded = true
          }
          return res
        },
        { signal: options.signal, timeoutMs: uploadTimeoutMs, baseDelayMs: this.baseDelayMs },
      )
    }
    catch (error) {
      // PUT を実際に送出し、まだ成功応答を受信しておらず、かつユーザーが明示的にキャンセル（options.signal.aborted）
      // した場合のみ、当該アップロード固有ファイルの部分残留を抑えるためベストエフォートで DELETE を試みる。
      // タイムアウト・ネットワーク断・応答消失・成功応答受信後は正常保存済み誤削除を防ぐため DELETE しない。
      if (putDispatched && !putSucceeded && Boolean(options.signal?.aborted) && !isCloudTimeoutError(error)) {
        await this.tryDeleteOnUserCancel(fileUrl, authHeader)
      }
      throw error
    }

    if (!response.ok) {
      if (response.status === 413) {
        throw new Error(`サーバーのアップロードサイズ上限（HTTP 413）を超過しました: ${response.text}`)
      }
      throw new Error(`アップロードに失敗しました: ${response.status} ${response.text}`)
    }

    return `tasket-backups/${payload.filename}`
  }

  /**
   * データをストリームとしてダウンロード
   */
  async download(path: string, options: CloudTransferOptions = {}): Promise<CloudDownloadResult> {
    const endpoint = this.config.endpoint
    if (!endpoint) {
      throw new Error('エンドポイントが設定されていません')
    }

    const authHeader = await this.getAuthHeader()
    const baseUrl = endpoint.endsWith('/') ? endpoint : `${endpoint}/`
    const fileUrl = `${baseUrl}${path}`

    const response = await fetchWithRetry(
      timedSignal => fetch(fileUrl, {
        method: 'GET',
        headers: {
          Authorization: authHeader,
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
    const endpoint = this.config.endpoint
    if (!endpoint) {
      throw new Error('エンドポイントが設定されていません')
    }

    const authHeader = await this.getAuthHeader()
    const baseUrl = endpoint.endsWith('/') ? endpoint : `${endpoint}/`
    const dirUrl = `${baseUrl}tasket-backups`

    const response = await fetchTextWithRetry(
      timedSignal => fetch(dirUrl, {
        method: 'PROPFIND',
        headers: {
          'Authorization': authHeader,
          'Depth': '1',
          'Content-Type': 'application/xml',
        },
        body: `<?xml version="1.0" encoding="utf-8" ?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:getcontentlength/>
    <D:getlastmodified/>
  </D:prop>
</D:propfind>`,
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

    const responses = doc.getElementsByTagNameNS('DAV:', 'response')
    const files: Array<{ path: string, size: number, lastModified: Date }> = []

    for (let i = 0; i < responses.length; i++) {
      const responseElement = responses[i]
      if (!responseElement) continue

      const hrefElement = responseElement.getElementsByTagNameNS('DAV:', 'href')[0]
      if (!hrefElement) continue

      const href = hrefElement.textContent || ''

      // ディレクトリ自体はスキップ
      if (href.endsWith('/tasket-backups') || href.endsWith('/tasket-backups/')) {
        continue
      }

      // ファイル名を抽出
      const pathParts = href.split('/')
      const rawFileName = pathParts[pathParts.length - 1]
      if (!rawFileName || rawFileName === 'tasket-backups') {
        continue
      }

      let fileName = rawFileName
      try {
        fileName = decodeURIComponent(rawFileName)
      }
      catch {
        fileName = rawFileName
      }

      const propstatElement = responseElement.getElementsByTagNameNS('DAV:', 'propstat')[0]
      if (!propstatElement) continue

      const propElement = propstatElement.getElementsByTagNameNS('DAV:', 'prop')[0]
      if (!propElement) continue

      const sizeElement = propElement.getElementsByTagNameNS('DAV:', 'getcontentlength')[0]
      const modifiedElement = propElement.getElementsByTagNameNS('DAV:', 'getlastmodified')[0]

      const size = sizeElement ? parseInt(sizeElement.textContent || '0', 10) : 0
      const lastModified = modifiedElement ? new Date(modifiedElement.textContent || '') : new Date()

      // 有効なデータのみ追加
      if (fileName && !isNaN(size) && !isNaN(lastModified.getTime())) {
        files.push({
          path: `tasket-backups/${fileName}`,
          size,
          lastModified,
        })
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
      const endpoint = this.config.endpoint
      if (!endpoint) {
        return false
      }

      const authHeader = await this.getAuthHeader()

      // OPTIONSメソッドで接続確認
      const response = await fetch(endpoint, {
        method: 'OPTIONS',
        headers: {
          Authorization: authHeader,
        },
        signal: timed.signal,
      })
      await response.body?.cancel().catch(() => {})

      return response.ok || response.status === 200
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
