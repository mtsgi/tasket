/**
 * クラウドアダプター共通の HTTP リトライ・ストリーム受信ヘルパー
 *
 * - リトライ対象: ネットワーク断（TypeError等）、HTTP 408 / 429 / 500 / 502 / 503 / 504
 * - 非リトライ対象: HTTP 400 / 401 / 403 / 404 / 409 / 413、およびユーザー中断（AbortError）
 * - Retry-After ヘッダーと指数バックオフ＋ジッターを尊重する
 */
import type { CloudDownloadResult } from '~/types/cloudBackup'
import { isBackupAbortError, throwIfAborted } from '~/utils/backupCodec'

export const DEFAULT_MAX_RETRIES = 3
export const DEFAULT_BASE_DELAY_MS = 1000
const MAX_RETRY_AFTER_MS = 30_000

const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504])

export function isRetryableHttpStatus(status: number): boolean {
  return RETRYABLE_STATUS_CODES.has(status)
}

export function parseContentLength(headers: Headers): number | undefined {
  const raw = headers.get('content-length')
  if (!raw) return undefined
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

export async function responseToDownloadResult(response: Response): Promise<CloudDownloadResult> {
  const contentLength = parseContentLength(response.headers)
  const contentType = response.headers.get('content-type') || undefined

  if (response.body) {
    return {
      stream: response.body,
      contentLength,
      contentType,
    }
  }

  const blob = await response.blob()
  return {
    stream: blob.stream(),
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
 * 冪等な HTTP リクエストを安全な条件のもとで指数バックオフリトライする。
 */
export async function fetchWithRetry(
  executor: (attempt: number) => Promise<Response>,
  options: {
    maxRetries?: number
    baseDelayMs?: number
    signal?: AbortSignal
    shouldRetryResponse?: (response: Response) => boolean
  } = {},
): Promise<Response> {
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
  const { signal, shouldRetryResponse } = options

  let lastError: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    throwIfAborted(signal)

    try {
      const response = await executor(attempt)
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
