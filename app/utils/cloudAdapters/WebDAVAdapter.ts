/**
 * WebDAVストレージアダプター
 * WebDAV対応のクラウドストレージ（Nextcloud、ownCloud、Box、など）に対応
 *
 * - Content-Encoding は付与せずバイナリをそのまま PUT する
 * - 応答消失（ネットワーク断・タイムアウト等）時はサーバー側で保存が完了している可能性があるため
 *   誤削除を防ぐ目的で DELETE は送信しない。ユーザーが明示的にキャンセル（AbortError）した場合のみ
 *   ベストエフォートで DELETE クリーンアップを試みる。
 */
import { BaseCloudAdapter } from './BaseCloudAdapter'
import { fetchWithRetry, responseToDownloadResult } from './httpRetry'
import type { CloudBackupConfig, CloudDownloadResult, CloudTransferOptions, CloudUploadPayload } from '~/types/cloudBackup'
import { isBackupAbortError } from '~/utils/backupCodec'
import { decrypt } from '~/utils/encryption'

export class WebDAVAdapter extends BaseCloudAdapter {
  private config: CloudBackupConfig

  constructor(config: CloudBackupConfig) {
    super()
    this.config = config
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
      const checkResponse = await fetchWithRetry(
        () => fetch(url, {
          method: 'PROPFIND',
          headers: {
            Authorization: authHeader,
            Depth: '0',
          },
          signal,
        }),
        { signal },
      )

      if (checkResponse.status === 404) {
        const mkcolResponse = await fetchWithRetry(
          () => fetch(url, {
            method: 'MKCOL',
            headers: {
              Authorization: authHeader,
            },
            signal,
          }),
          { signal },
        )

        if (!mkcolResponse.ok && mkcolResponse.status !== 405) { // 405は既に存在する場合
          throw new Error(`ディレクトリの作成に失敗しました: ${mkcolResponse.status}`)
        }
      }
    }
    catch (error) {
      if (isBackupAbortError(error) || signal?.aborted) {
        throw error
      }
      console.error('ディレクトリの作成/確認中にエラー:', error)
      // エラーは無視して続行（既に存在する可能性がある）
    }
  }

  private async tryDeleteOnUserCancel(fileUrl: string, authHeader: string): Promise<void> {
    try {
      await fetch(fileUrl, {
        method: 'DELETE',
        headers: {
          Authorization: authHeader,
        },
      })
    }
    catch {
      // クリーンアップ失敗は元のキャンセルエラーを優先するため握り潰す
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

    let response: Response
    try {
      response = await fetchWithRetry(
        () => fetch(fileUrl, {
          method: 'PUT',
          headers: {
            'Authorization': authHeader,
            'Content-Type': payload.contentType,
          },
          body: payload.blob,
          signal: options.signal,
        }),
        { signal: options.signal },
      )
    }
    catch (error) {
      // ユーザーによる明示的キャンセル時のみ、途中生成ファイルの残留を抑えるためベストエフォートで DELETE を試みる。
      // ネットワーク断・応答消失時はサーバー側で正常完了している可能性があるため DELETE しない。
      if (isBackupAbortError(error) || options.signal?.aborted) {
        await this.tryDeleteOnUserCancel(fileUrl, authHeader)
      }
      throw error
    }

    if (!response.ok) {
      const errorText = await response.text()
      if (response.status === 413) {
        throw new Error(`サーバーのアップロードサイズ上限（HTTP 413）を超過しました: ${errorText}`)
      }
      throw new Error(`アップロードに失敗しました: ${response.status} ${errorText}`)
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
      () => fetch(fileUrl, {
        method: 'GET',
        headers: {
          Authorization: authHeader,
        },
        signal: options.signal,
      }),
      { signal: options.signal },
    )

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`ダウンロードに失敗しました: ${response.status} ${errorText}`)
    }

    return await responseToDownloadResult(response)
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

    const response = await fetchWithRetry(() => fetch(dirUrl, {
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
    }))

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`リスト取得に失敗しました: ${response.status} ${errorText}`)
    }

    const xml = await response.text()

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
      })

      return response.ok || response.status === 200
    }
    catch (error) {
      console.error('接続テストに失敗しました:', error)
      return false
    }
  }
}
