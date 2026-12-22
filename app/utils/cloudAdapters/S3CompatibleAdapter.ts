/**
 * S3互換ストレージアダプター
 * AWS S3、MinIO、Wasabi、Cloudflare R2などのS3互換APIを使用
 *
 * - HTTPS接続時は AWS Signature Version 4 の UNSIGNED-PAYLOAD を優先し、
 *   Blob -> ArrayBuffer の大容量複製を回避する（400/501拒否時またはHTTP接続時はバイナリSHA-256へ自動フォールバック）
 * - Content-Encoding は付与せず Content-Type: application/gzip（または application/json）で保存し、
 *   CDN/ブラウザの自動解凍による二重解凍を防止する
 */
import { BaseCloudAdapter } from './BaseCloudAdapter'
import {
  computeUploadTimeoutMs,
  DEFAULT_BASE_DELAY_MS,
  DOWNLOAD_IDLE_TIMEOUT_MS,
  fetchTextWithRetry,
  fetchWithRetry,
  METADATA_TIMEOUT_MS,
  readResponseTextWithTimeout,
  responseToDownloadResult,
  type FetchTextResult,
} from './httpRetry'
import type { CloudBackupConfig, CloudDownloadResult, CloudTransferOptions, CloudUploadPayload } from '~/types/cloudBackup'
import { decrypt } from '~/utils/encryption'

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD'

export interface S3CompatibleAdapterOptions {
  uploadTimeoutMs?: number
  downloadIdleTimeoutMs?: number
  metadataTimeoutMs?: number
  baseDelayMs?: number
}

export class S3CompatibleAdapter extends BaseCloudAdapter {
  private config: CloudBackupConfig
  private readonly uploadTimeoutMs?: number
  private readonly downloadIdleTimeoutMs: number
  private readonly metadataTimeoutMs: number
  private readonly baseDelayMs: number

  constructor(
    config: CloudBackupConfig,
    options: S3CompatibleAdapterOptions = {},
  ) {
    super()
    this.config = config
    this.uploadTimeoutMs = options.uploadTimeoutMs
    this.downloadIdleTimeoutMs = options.downloadIdleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS
    this.metadataTimeoutMs = options.metadataTimeoutMs ?? METADATA_TIMEOUT_MS
    this.baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
  }

  /**
   * Uint8ArrayをArrayBufferに変換（SharedArrayBufferを回避するためにコピー）
   */
  private toArrayBuffer(data: Uint8Array): ArrayBuffer {
    const copied = new Uint8Array(data.byteLength)
    copied.set(data)
    return copied.buffer
  }

  /**
   * AWS Signature Version 4を使用してリクエストに署名
   */
  private async signRequest(
    method: string,
    url: string,
    options: {
      payloadHash?: string
      contentType?: string
      headers?: Record<string, string>
    } = {},
  ): Promise<{ url: string, headers: Record<string, string> }> {
    // 認証情報を復号化
    const accessKeyId = this.config.accessKeyId ? await decrypt(this.config.accessKeyId) : ''
    const secretAccessKey = this.config.secretAccessKey ? await decrypt(this.config.secretAccessKey) : ''

    if (!accessKeyId || !secretAccessKey) {
      throw new Error('認証情報が設定されていません')
    }

    // 日時の取得
    const now = new Date()
    const dateStamp = now.toISOString().slice(0, 10).replace(/-/g, '')
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')

    // ヘッダーの準備
    const urlObj = new URL(url)
    const host = urlObj.host
    const canonicalUri = urlObj.pathname || '/'

    // クエリパラメータをソートして正規化
    const queryParams = new URLSearchParams(urlObj.search)
    const sortedParams = Array.from(queryParams.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
      .join('&')
    const canonicalQueryString = sortedParams

    const payloadHash = options.payloadHash ?? EMPTY_SHA256

    const requestHeaders: Record<string, string> = {
      'host': host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      ...options.headers,
    }

    if (options.contentType && method !== 'GET') {
      requestHeaders['content-type'] = options.contentType
    }

    // 正規化されたヘッダー（小文字キーでソート）
    const normalizedEntries = Object.entries(requestHeaders)
      .map(([key, value]) => [key.toLowerCase(), value.trim()] as const)
      .sort(([a], [b]) => a.localeCompare(b))

    const canonicalHeaders = normalizedEntries
      .map(([key, value]) => `${key}:${value}\n`)
      .join('')

    const signedHeaders = normalizedEntries.map(([key]) => key).join(';')

    // 正規リクエスト
    const canonicalRequest = [
      method,
      canonicalUri,
      canonicalQueryString,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n')

    // 署名文字列
    const region = this.config.region || 'us-east-1'
    const service = 's3'
    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      await this.sha256Text(canonicalRequest),
    ].join('\n')

    // 署名キーの導出
    const signingKey = await this.getSignatureKey(secretAccessKey, dateStamp, region, service)

    // 署名の計算
    const signature = await this.hmac(signingKey, stringToSign)

    // 認証ヘッダー
    const authorizationHeader = [
      `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}`,
      `SignedHeaders=${signedHeaders}`,
      `Signature=${signature}`,
    ].join(', ')

    // fetch へ渡すヘッダーからは禁止ヘッダー 'host' を除外する
    const fetchHeaders: Record<string, string> = {}
    for (const [key, value] of normalizedEntries) {
      if (key === 'host') continue
      fetchHeaders[key] = value
    }
    fetchHeaders['authorization'] = authorizationHeader

    return { url, headers: fetchHeaders }
  }

  /**
   * 文字列のSHA256ハッシュを計算
   */
  private async sha256Text(message: string): Promise<string> {
    const msgBuffer = new TextEncoder().encode(message)
    return await this.sha256Binary(msgBuffer)
  }

  /**
   * バイナリのSHA256ハッシュを計算（TextEncoderを介さず直接ハッシュ化）
   */
  private async sha256Binary(data: ArrayBuffer | Uint8Array): Promise<string> {
    const input = data instanceof Uint8Array ? this.toArrayBuffer(data) : data
    const hashBuffer = await crypto.subtle.digest('SHA-256', input)
    const hashArray = Array.from(new Uint8Array(hashBuffer))
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('')
  }

  /**
   * HMAC-SHA256を計算
   */
  private async hmac(key: CryptoKey | Uint8Array, message: string): Promise<string> {
    const msgBuffer = new TextEncoder().encode(message)

    let cryptoKey: CryptoKey
    if (key instanceof Uint8Array) {
      cryptoKey = await crypto.subtle.importKey(
        'raw',
        this.toArrayBuffer(key),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      )
    }
    else {
      cryptoKey = key
    }

    const signature = await crypto.subtle.sign('HMAC', cryptoKey, msgBuffer)
    const signatureArray = Array.from(new Uint8Array(signature))
    return signatureArray.map(b => b.toString(16).padStart(2, '0')).join('')
  }

  /**
   * HMAC-SHA256を計算（バイナリ出力）
   */
  private async hmacBinary(key: Uint8Array, message: string): Promise<Uint8Array> {
    const msgBuffer = new TextEncoder().encode(message)
    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      this.toArrayBuffer(key),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const signature = await crypto.subtle.sign('HMAC', cryptoKey, msgBuffer)
    return new Uint8Array(signature)
  }

  /**
   * 署名キーを導出
   */
  private async getSignatureKey(
    key: string,
    dateStamp: string,
    region: string,
    service: string,
  ): Promise<CryptoKey> {
    const kDate = await this.hmacBinary(new TextEncoder().encode('AWS4' + key), dateStamp)
    const kRegion = await this.hmacBinary(kDate, region)
    const kService = await this.hmacBinary(kRegion, service)
    const kSigning = await this.hmacBinary(kService, 'aws4_request')

    return await crypto.subtle.importKey(
      'raw',
      this.toArrayBuffer(kSigning),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
  }

  private getNormalizedEndpoint(): string {
    const endpoint = this.config.endpoint || 'https://s3.amazonaws.com'
    return endpoint.replace(/\/+$/, '')
  }

  /**
   * バイナリバックアップをアップロード（単一 PUT：上限 5 GiB）
   * HTTPS接続では UNSIGNED-PAYLOAD で Blob を直接送信し、非対応時や HTTP 接続時のみバイナリ SHA-256 へフォールバックする。
   */
  async upload(payload: CloudUploadPayload, options: CloudTransferOptions = {}): Promise<string> {
    const endpoint = this.getNormalizedEndpoint()
    const bucket = this.config.bucket

    if (!bucket) {
      throw new Error('バケット名が設定されていません')
    }

    const path = `tasket-backups/${payload.filename}`
    const url = `${endpoint}/${bucket}/${path}`
    const isHttps = new URL(url).protocol === 'https:'
    const uploadTimeoutMs = this.uploadTimeoutMs ?? computeUploadTimeoutMs(payload.size)

    const sendSignedPut = async (payloadHash: string, body: Blob | ArrayBuffer): Promise<FetchTextResult> => {
      return await fetchTextWithRetry(
        async (timedSignal) => {
          const { url: signedUrl, headers } = await this.signRequest('PUT', url, {
            payloadHash,
            contentType: payload.contentType,
          })
          return await fetch(signedUrl, {
            method: 'PUT',
            headers,
            body,
            mode: 'cors',
            credentials: 'omit',
            signal: timedSignal,
          })
        },
        { signal: options.signal, timeoutMs: uploadTimeoutMs, baseDelayMs: this.baseDelayMs },
      )
    }

    let response: FetchTextResult
    if (isHttps) {
      response = await sendSignedPut(UNSIGNED_PAYLOAD, payload.blob)

      // 一部の厳格なS3互換ゲートウェイが UNSIGNED-PAYLOAD を 400/501 で拒否した場合のみ SHA-256 署名へフォールバック
      if (response.status === 400 || response.status === 501) {
        const errorBody = response.text
        const shouldFallback = response.status === 501
          || /UNSIGNED-PAYLOAD|XAmzContentSHA256|InvalidArgument|InvalidRequest|NotImplemented/i.test(errorBody)

        if (shouldFallback) {
          let bodyBuffer: ArrayBuffer | null = await payload.blob.arrayBuffer()
          try {
            const digest = await this.sha256Binary(bodyBuffer)
            response = await sendSignedPut(digest, bodyBuffer)
          }
          finally {
            bodyBuffer = null
          }
        }
        else {
          throw new Error(`アップロードに失敗しました: ${response.status} ${errorBody}`)
        }
      }
    }
    else {
      let bodyBuffer: ArrayBuffer | null = await payload.blob.arrayBuffer()
      try {
        const digest = await this.sha256Binary(bodyBuffer)
        response = await sendSignedPut(digest, bodyBuffer)
      }
      finally {
        bodyBuffer = null
      }
    }

    if (!response.ok) {
      throw new Error(`アップロードに失敗しました: ${response.status} ${response.text}`)
    }

    return path
  }

  /**
   * データをストリームとしてダウンロード
   */
  async download(path: string, options: CloudTransferOptions = {}): Promise<CloudDownloadResult> {
    const endpoint = this.getNormalizedEndpoint()
    const bucket = this.config.bucket

    if (!bucket) {
      throw new Error('バケット名が設定されていません')
    }

    const url = `${endpoint}/${bucket}/${path}`

    const response = await fetchWithRetry(
      async (timedSignal) => {
        const { url: signedUrl, headers } = await this.signRequest('GET', url)
        return await fetch(signedUrl, {
          method: 'GET',
          headers,
          mode: 'cors',
          credentials: 'omit',
          signal: timedSignal,
        })
      },
      { signal: options.signal, timeoutMs: this.downloadIdleTimeoutMs, baseDelayMs: this.baseDelayMs },
    )

    if (!response.ok) {
      const errorText = await readResponseTextWithTimeout(response, this.metadataTimeoutMs, options.signal)
      console.error('Download request failed:', {
        status: response.status,
        url,
        path,
        error: errorText,
      })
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
    const endpoint = this.getNormalizedEndpoint()
    const bucket = this.config.bucket

    if (!bucket) {
      throw new Error('バケット名が設定されていません')
    }

    // クエリパラメータをURLエンコードして追加
    const prefix = encodeURIComponent('tasket-backups/')
    const url = `${endpoint}/${bucket}?list-type=2&prefix=${prefix}`

    const response = await fetchTextWithRetry(
      async (timedSignal) => {
        const { url: signedUrl, headers } = await this.signRequest('GET', url)
        return await fetch(signedUrl, {
          method: 'GET',
          headers,
          mode: 'cors',
          credentials: 'omit',
          signal: timedSignal,
        })
      },
      { timeoutMs: this.metadataTimeoutMs, baseDelayMs: this.baseDelayMs },
    )

    if (!response.ok) {
      console.error('List request failed:', {
        status: response.status,
        url,
        error: response.text,
      })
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

    const contents = doc.getElementsByTagName('Contents')

    const files: Array<{ path: string, size: number, lastModified: Date }> = []

    for (let i = 0; i < contents.length; i++) {
      const content = contents[i]
      if (!content) continue

      const keyElement = content.getElementsByTagName('Key')[0]
      const sizeElement = content.getElementsByTagName('Size')[0]
      const lastModifiedElement = content.getElementsByTagName('LastModified')[0]

      if (keyElement && sizeElement && lastModifiedElement) {
        const key = keyElement.textContent || ''
        const size = parseInt(sizeElement.textContent || '0', 10)
        const lastModified = new Date(lastModifiedElement.textContent || '')

        // 有効なデータのみ追加（ディレクトリプレースホルダを除外）
        if (key && !key.endsWith('/') && !isNaN(size) && !isNaN(lastModified.getTime())) {
          files.push({
            path: key,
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
    try {
      await this.list()
      return true
    }
    catch (error) {
      console.error('接続テストに失敗しました:', error)
      return false
    }
  }
}
