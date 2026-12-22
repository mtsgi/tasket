/**
 * クラウドアダプター共通の HTTP リトライ・タイムアウト・ストリーム受信ヘルパー
 *
 * - ユーザーキャンセル（AbortError）と通信タイムアウト（CloudTimeoutError）を明確に区別
 * - 大容量転送（150〜512 MiB）を短い総時間制限で誤中断しないよう、
 *   メタデータ／チャンク／単一大容量アップロード／ストリーム無通信（アイドル）の用途別タイムアウトを提供
 * - リトライ対象: ネットワーク断、CloudTimeoutError、HTTP 408 / 429 / 500 / 502 / 503 / 504
 * - 非リトライ対象: HTTP 400 / 401 / 403 / 404 / 409 / 413、およびユーザー中断（AbortError）
 */
import type { CloudDownloadResult } from '~/types/cloudBackup'
import { isBackupAbortError, throwIfAborted } from '~/utils/backupCodec'

export const DEFAULT_MAX_RETRIES = 3
export const DEFAULT_BASE_DELAY_MS = 1000
const MAX_RETRY_AFTER_MS = 30_000

/** メタデータ取得・接続テスト・一覧取得・コミット用タイムアウト（30秒） */
export const METADATA_TIMEOUT_MS = 30_000

/** ダウンロード応答ヘッダ待機およびストリーム無通信（アイドル）タイムアウト（60秒） */
export const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000

/** チャンク分割送信（16〜32 MiB）用タイムアウト（3分） */
export const CHUNK_TRANSFER_TIMEOUT_MS = 180_000

const MIN_UPLOAD_TIMEOUT_MS = 120_000
const MAX_UPLOAD_TIMEOUT_MS = 900_000
/** 単一PUTタイムアウト計算時の最低想定帯域（256 KiB/s ≈ 2 Mbps） */
const ASSUMED_MIN_UPLOAD_BYTES_PER_SEC = 256 * 1024

const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504])

/**
 * クラウド通信タイムアウト専用エラー（ユーザーのキャンセルと明確に区別する）
 */
export class CloudTimeoutError extends Error {
  readonly i18nKey = 'クラウドとの通信がタイムアウトしました'
  readonly isTimeout = true

  constructor(detail?: string) {
    super(detail ? `クラウドとの通信がタイムアウトしました (${detail})` : 'クラウドとの通信がタイムアウトしました')
    this.name = 'CloudTimeoutError'
  }
}

export function isCloudTimeoutError(error: unknown): error is CloudTimeoutError {
  return error instanceof CloudTimeoutError || (error instanceof Error && error.name === 'CloudTimeoutError')
}

export function isRetryableHttpStatus(status: number): boolean {
  return RETRYABLE_STATUS_CODES.has(status)
}

/**
 * ペイロードサイズに応じた単一アップロード用タイムアウト（2分〜15分）を算出する。
 * 150MB〜512MB の低速モバイル回線でのアップロードが短い固定タイムアウトで中断されないよう配慮。
 */
export function computeUploadTimeoutMs(byteSize: number): number {
  const estimatedMs = Math.ceil(byteSize / ASSUMED_MIN_UPLOAD_BYTES_PER_SEC) * 1000
  return Math.max(MIN_UPLOAD_TIMEOUT_MS, Math.min(MAX_UPLOAD_TIMEOUT_MS, estimatedMs))
}

export interface TimedAbortHandle {
  signal: AbortSignal
  didTimeout: () => boolean
  cleanup: () => void
}

/**
 * ユーザー操作の AbortSignal と通信タイムアウトを合成した AbortSignal を生成し、
 * 中断要因が「ユーザーキャンセル」か「タイムアウト」かを正確に判別できるようにする。
 */
export function createTimedAbortSignal(timeoutMs: number, userSignal?: AbortSignal): TimedAbortHandle {
  const controller = new AbortController()
  let timedOut = false

  const onUserAbort = () => {
    controller.abort(userSignal?.reason)
  }

  if (userSignal?.aborted) {
    controller.abort(userSignal.reason)
  }
  else {
    userSignal?.addEventListener('abort', onUserAbort, { once: true })
  }

  const timer = timeoutMs > 0
    ? setTimeout(() => {
        if (!userSignal?.aborted) {
          timedOut = true
          controller.abort(new CloudTimeoutError(`${timeoutMs}ms`))
        }
      }, timeoutMs)
    : undefined

  return {
    signal: controller.signal,
    didTimeout: () => timedOut && !userSignal?.aborted,
    cleanup: () => {
      if (timer !== undefined) clearTimeout(timer)
      userSignal?.removeEventListener('abort', onUserAbort)
    },
  }
}

/**
 * ダウンロードストリームにチャンク間の無通信（アイドル）タイムアウトを適用する。
 * データが流れ続けている限り大容量ダウンロードを総時間で打ち切らず、
 * 一定時間（既定 60 秒）無応答のまま固着した場合のみ CloudTimeoutError で中断する。
 */
export function withStreamIdleTimeout(
  source: ReadableStream<Uint8Array>,
  idleTimeoutMs: number = DOWNLOAD_IDLE_TIMEOUT_MS,
  userSignal?: AbortSignal,
): ReadableStream<Uint8Array> {
  if (idleTimeoutMs <= 0) return source

  const reader = source.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let timer: ReturnType<typeof setTimeout> | undefined
      let timedOut = false

      const onUserAbort = () => {
        if (timer !== undefined) clearTimeout(timer)
        void reader.cancel().catch(() => {})
      }

      if (userSignal?.aborted) {
        await reader.cancel().catch(() => {})
        reader.releaseLock()
        controller.error(new DOMException('Aborted', 'AbortError'))
        return
      }
      userSignal?.addEventListener('abort', onUserAbort, { once: true })

      try {
        const readResult = await new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
          timer = setTimeout(() => {
            timedOut = true
            void reader.cancel().catch(() => {})
            reject(new CloudTimeoutError(`stream idle ${idleTimeoutMs}ms`))
          }, idleTimeoutMs)

          reader.read().then(resolve, reject)
        })

        if (readResult.done) {
          reader.releaseLock()
          controller.close()
          return
        }
        if (readResult.value) {
          controller.enqueue(readResult.value)
        }
      }
      catch (error) {
        await reader.cancel().catch(() => {})
        try {
          reader.releaseLock()
        }
        catch {
          // 既に解放済み
        }
        if (timedOut && !userSignal?.aborted) {
          controller.error(new CloudTimeoutError(`stream idle ${idleTimeoutMs}ms`))
        }
        else {
          controller.error(error)
        }
      }
      finally {
        if (timer !== undefined) clearTimeout(timer)
        userSignal?.removeEventListener('abort', onUserAbort)
      }
    },
    async cancel() {
      await reader.cancel().catch(() => {})
      try {
        reader.releaseLock()
      }
      catch {
        // 既に解放済み
      }
    },
  })
}

export function parseContentLength(headers: Headers): number | undefined {
  const raw = headers.get('content-length')
  if (!raw) return undefined
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

export async function responseToDownloadResult(
  response: Response,
  options: { idleTimeoutMs?: number, signal?: AbortSignal } = {},
): Promise<CloudDownloadResult> {
  const contentLength = parseContentLength(response.headers)
  const contentType = response.headers.get('content-type') || undefined
  const idleTimeoutMs = options.idleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS

  if (response.body) {
    return {
      stream: withStreamIdleTimeout(response.body, idleTimeoutMs, options.signal),
      contentLength,
      contentType,
    }
  }

  const blob = await response.blob()
  return {
    stream: withStreamIdleTimeout(blob.stream(), idleTimeoutMs, options.signal),
    contentLength: contentLength ?? blob.size,
    contentType: contentType ?? (blob.type || undefined),
  }
}

function parseRetryAfterMs(headers: Headers): number | undefined {
  const raw = headers.get('retry-after')
  if (!raw) return undefined
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
  }
  const timestamp = Date.parse(raw)
  if (!Number.isNaN(timestamp)) {
    return Math.min(Math.max(0, timestamp - Date.now()), MAX_RETRY_AFTER_MS)
  }
  return undefined
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    throwIfAborted(signal)
    return Promise.resolve()
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * 冪等な HTTP リクエストを安全なタイムアウトおよび指数バックオフ付きで実行する。
 * - タイムアウト時は CloudTimeoutError として扱い、ユーザーキャンセル（AbortError）とは区別してリトライ対象とする。
 */
export async function fetchWithRetry(
  executor: (signal: AbortSignal, attempt: number) => Promise<Response>,
  options: {
    maxRetries?: number
    baseDelayMs?: number
    timeoutMs?: number
    signal?: AbortSignal
    shouldRetryResponse?: (response: Response) => boolean
  } = {},
): Promise<Response> {
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
  const timeoutMs = options.timeoutMs ?? METADATA_TIMEOUT_MS
  const { signal, shouldRetryResponse } = options

  let lastError: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    throwIfAborted(signal)
    const timed = createTimedAbortSignal(timeoutMs, signal)

    try {
      const response = await executor(timed.signal, attempt)
      timed.cleanup()

      const retryable = shouldRetryResponse
        ? shouldRetryResponse(response)
        : isRetryableHttpStatus(response.status)

      if (!retryable || attempt >= maxRetries) {
        return response
      }

      const retryAfter = parseRetryAfterMs(response.headers)
      // リトライ前に未読ボディを解放して接続リークを防ぐ
      await response.body?.cancel().catch(() => {})

      const jitter = Math.floor(Math.random() * 250)
      const delayMs = retryAfter ?? (baseDelayMs * (2 ** attempt) + jitter)
      await sleepWithAbort(delayMs, signal)
    }
    catch (error) {
      const wasTimeout = timed.didTimeout()
      timed.cleanup()

      if (wasTimeout) {
        const timeoutError = new CloudTimeoutError(`${timeoutMs}ms`)
        lastError = timeoutError
        if (attempt >= maxRetries) {
          throw timeoutError
        }
        const jitter = Math.floor(Math.random() * 250)
        const delayMs = baseDelayMs * (2 ** attempt) + jitter
        await sleepWithAbort(delayMs, signal)
        continue
      }

      if (isBackupAbortError(error) || signal?.aborted) {
        throw error
      }
      lastError = error
      if (attempt >= maxRetries) {
        throw error
      }
      const jitter = Math.floor(Math.random() * 250)
      const delayMs = baseDelayMs * (2 ** attempt) + jitter
      await sleepWithAbort(delayMs, signal)
    }
  }

  throw lastError ?? new Error('通信に失敗しました')
}
