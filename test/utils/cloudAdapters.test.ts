import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudBackupConfig, CloudUploadPayload } from '~/types/cloudBackup'
import { S3CompatibleAdapter } from '~/utils/cloudAdapters/S3CompatibleAdapter'
import { WebDAVAdapter } from '~/utils/cloudAdapters/WebDAVAdapter'
import { computeDropboxContentHash, DropboxAdapter } from '~/utils/cloudAdapters/DropboxAdapter'
import { AZURE_API_VERSION, AzureBlobAdapter } from '~/utils/cloudAdapters/AzureBlobAdapter'
import {
  CloudTimeoutError,
  computeUploadTimeoutMs,
  fetchTextWithRetry,
  fetchWithRetry,
  isCloudTimeoutError,
  withStreamIdleTimeout,
} from '~/utils/cloudAdapters/httpRetry'
import { isBackupAbortError } from '~/utils/backupCodec'
import { encrypt } from '~/utils/encryption'

function makePayload(content: string | Uint8Array, filename = 'tasket-backup-2026-12-22.json.gz', contentType: 'application/gzip' | 'application/json' = 'application/gzip'): CloudUploadPayload {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
  const blob = new Blob([bytes], { type: contentType })
  return { blob, filename, contentType, size: blob.size }
}

function makeBaseConfig(overrides: Partial<CloudBackupConfig>): CloudBackupConfig {
  const now = new Date('2026-12-22T00:00:00Z')
  return {
    id: 'cfg-1',
    provider: 's3-compatible',
    name: 'Test',
    isEnabled: true,
    autoBackup: false,
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

function makeHangingFetch(onCall?: (url: string, init?: RequestInit) => void) {
  return vi.fn().mockImplementation((url: string, init?: RequestInit) => {
    onCall?.(url, init)
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'))
      }, { once: true })
    })
  })
}

/**
 * レスポンスヘッダは即時に正常到着するが、本文ストリームの受信が途中で停止する Response を生成する
 */
function makeStalledBodyResponse(status = 200, initialChunk?: string): Response {
  let sentInitial = false
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (initialChunk && !sentInitial) {
        sentInitial = true
        controller.enqueue(new TextEncoder().encode(initialChunk))
        return
      }
      return new Promise(() => {})
    },
  })
  return new Response(stream, { status })
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('httpRetry', () => {
  it('503 / 429 / ネットワークエラーをリトライし、403 / 413 / AbortError は即時失敗する', async () => {
    let attempts = 0
    const res = await fetchWithRetry(async () => {
      attempts += 1
      if (attempts === 1) return new Response('busy', { status: 503 })
      if (attempts === 2) return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } })
      return new Response('ok', { status: 200 })
    }, { baseDelayMs: 1 })
    expect(res.status).toBe(200)
    expect(attempts).toBe(3)

    let forbiddenAttempts = 0
    const forbidden = await fetchWithRetry(async () => {
      forbiddenAttempts += 1
      return new Response('denied', { status: 403 })
    }, { baseDelayMs: 1 })
    expect(forbidden.status).toBe(403)
    expect(forbiddenAttempts).toBe(1)

    const controller = new AbortController()
    controller.abort()
    await expect(fetchWithRetry(async () => new Response('ok'), { signal: controller.signal })).rejects.toThrow()
  })

  it('タイムアウトを CloudTimeoutError としてユーザーキャンセルと区別し、リトライ後に上限到達で送出する', async () => {
    let attempts = 0
    const err = await fetchWithRetry(
      timedSignal => new Promise<Response>((_resolve, reject) => {
        attempts += 1
        timedSignal.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        }, { once: true })
      }),
      { maxRetries: 1, baseDelayMs: 1, timeoutMs: 20 },
    ).catch(e => e)

    expect(attempts).toBe(2)
    expect(err).toBeInstanceOf(CloudTimeoutError)
    expect(isCloudTimeoutError(err)).toBe(true)
    expect(isBackupAbortError(err)).toBe(false)

    // ユーザーキャンセルはタイムアウトではなく AbortError として即座に中断する
    const controller = new AbortController()
    let cancelAttempts = 0
    const cancelErr = await fetchWithRetry(
      timedSignal => new Promise<Response>((_resolve, reject) => {
        cancelAttempts += 1
        timedSignal.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        }, { once: true })
        setTimeout(() => controller.abort(), 5)
      }),
      { maxRetries: 2, baseDelayMs: 1, timeoutMs: 500, signal: controller.signal },
    ).catch(e => e)

    expect(cancelAttempts).toBe(1)
    expect(isCloudTimeoutError(cancelErr)).toBe(false)
    expect(isBackupAbortError(cancelErr)).toBe(true)
  })

  it('withStreamIdleTimeout は無通信が継続した場合のみ CloudTimeoutError で中断し、大容量アップロードタイムアウトはサイズに応じて延長される', async () => {
    expect(computeUploadTimeoutMs(1024)).toBeGreaterThanOrEqual(120_000)
    expect(computeUploadTimeoutMs(200 * 1024 * 1024)).toBeGreaterThan(computeUploadTimeoutMs(10 * 1024 * 1024))

    const stalled = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise(() => {})
      },
    })
    const wrapped = withStreamIdleTimeout(stalled, 25)
    const reader = wrapped.getReader()
    await expect(reader.read()).rejects.toBeInstanceOf(CloudTimeoutError)
  })
})

describe('S3CompatibleAdapter', () => {
  it('HTTPS接続時は UNSIGNED-PAYLOAD 署名で Blob を直接 PUT し、Content-Encoding を付与しない', async () => {
    const config = makeBaseConfig({
      provider: 's3-compatible',
      endpoint: 'https://account.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'my-bucket',
      accessKeyId: await encrypt('AKIAEXAMPLE'),
      secretAccessKey: await encrypt('SECRETEXAMPLE'),
    })
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const adapter = new S3CompatibleAdapter(config)
    const payload = makePayload(new Uint8Array([0x1F, 0x8B, 0x08, 0x00]), 'backup.json.gz', 'application/gzip')
    const remotePath = await adapter.upload(payload)

    expect(remotePath).toBe('tasket-backups/backup.json.gz')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://account.r2.cloudflarestorage.com/my-bucket/tasket-backups/backup.json.gz')
    expect(init.method).toBe('PUT')
    expect(init.body).toBe(payload.blob)
    expect(init.headers['x-amz-content-sha256']).toBe('UNSIGNED-PAYLOAD')
    expect(init.headers['content-type']).toBe('application/gzip')
    expect(init.headers['content-encoding']).toBeUndefined()
    expect(init.headers['authorization']).toContain('SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date')
  })

  it('HTTPS で UNSIGNED-PAYLOAD が 400/501 で拒否された場合はバイナリ SHA-256 署名へ自動フォールバックする', async () => {
    const config = makeBaseConfig({
      provider: 's3-compatible',
      endpoint: 'https://strict-s3.example.com',
      region: 'us-east-1',
      bucket: 'my-bucket',
      accessKeyId: await encrypt('AKIAEXAMPLE'),
      secretAccessKey: await encrypt('SECRETEXAMPLE'),
    })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('<Code>XAmzContentSHA256Mismatch</Code>', { status: 400 }))
      .mockResolvedValueOnce(new Response('', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const adapter = new S3CompatibleAdapter(config)
    const payload = makePayload(new Uint8Array([0x1F, 0x8B, 0x08, 0x00]), 'fallback.json.gz', 'application/gzip')
    const remotePath = await adapter.upload(payload)

    expect(remotePath).toBe('tasket-backups/fallback.json.gz')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0]![1].headers['x-amz-content-sha256']).toBe('UNSIGNED-PAYLOAD')
    expect(fetchMock.mock.calls[1]![1].headers['x-amz-content-sha256']).toMatch(/^[0-9a-f]{64}$/)
    expect(fetchMock.mock.calls[1]![1].body).toBeInstanceOf(ArrayBuffer)
  })

  it('HTTP エンドポイントでは最初からバイナリ SHA-256 署名を使用し、download はストリームを返す', async () => {
    const config = makeBaseConfig({
      provider: 's3-compatible',
      endpoint: 'http://localhost:9000',
      region: 'us-east-1',
      bucket: 'local-bucket',
      accessKeyId: await encrypt('minioadmin'),
      secretAccessKey: await encrypt('minioadmin'),
    })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 200 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([0x1F, 0x8B]), {
        status: 200,
        headers: { 'content-length': '2', 'content-type': 'application/gzip' },
      }))
    vi.stubGlobal('fetch', fetchMock)

    const adapter = new S3CompatibleAdapter(config)
    const payload = makePayload(new Uint8Array([0x1F, 0x8B]), 'local.json.gz', 'application/gzip')
    await adapter.upload(payload)
    expect(fetchMock.mock.calls[0]![1].headers['x-amz-content-sha256']).toMatch(/^[0-9a-f]{64}$/)

    const dl = await adapter.download('tasket-backups/local.json.gz')
    expect(dl.contentLength).toBe(2)
    expect(dl.contentType).toBe('application/gzip')
    const bytes = new Uint8Array(await new Response(dl.stream).arrayBuffer())
    expect(Array.from(bytes)).toEqual([0x1F, 0x8B])
  })

  it('list() が旧 .json と新 .json.gz の両方を一覧に返す', async () => {
    const config = makeBaseConfig({
      provider: 's3-compatible',
      endpoint: 'https://account.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'my-bucket',
      accessKeyId: await encrypt('AKIA'),
      secretAccessKey: await encrypt('SECRET'),
    })
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult>
  <Contents><Key>tasket-backups/old.json</Key><Size>1200</Size><LastModified>2026-12-01T00:00:00.000Z</LastModified></Contents>
  <Contents><Key>tasket-backups/new.json.gz</Key><Size>800</Size><LastModified>2026-12-22T00:00:00.000Z</LastModified></Contents>
</ListBucketResult>`
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(xml, { status: 200 })))

    const files = await new S3CompatibleAdapter(config).list()
    expect(files.map(f => f.path)).toEqual(['tasket-backups/old.json', 'tasket-backups/new.json.gz'])
  })
})

describe('WebDAVAdapter', () => {
  it('ネットワークエラー（応答消失）時は正常なバックアップ誤削除を防ぐため DELETE を送信しない', async () => {
    const origSetTimeout = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: (...args: unknown[]) => void, delay?: number) => {
      // リトライバックオフ（数秒）のみ短縮し、タイムアウトタイマー（30秒〜）は即発火させない
      if (typeof delay === 'number' && delay < 10_000) {
        return origSetTimeout(fn, 1)
      }
      return origSetTimeout(fn, delay)
    }) as typeof setTimeout)

    const config = makeBaseConfig({
      provider: 'webdav',
      endpoint: 'https://dav.example.com/files',
      accessKeyId: await encrypt('user'),
      secretAccessKey: await encrypt('pass'),
    })
    const methods: string[] = []
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      methods.push(init?.method || 'GET')
      if (init?.method === 'PROPFIND') return new Response('', { status: 207 })
      if (init?.method === 'PUT') throw new TypeError('Network lost after send')
      return new Response('', { status: 200 })
    }))

    const adapter = new WebDAVAdapter(config)
    await expect(adapter.upload(makePayload('{"version":10}'))).rejects.toThrow('Network lost')
    expect(methods).not.toContain('DELETE')
  })

  it('PUT がタイムアウトした場合は CloudTimeoutError を送出し、正常保存済みファイルの誤削除を防ぐため DELETE を送信しない', async () => {
    const origSetTimeout = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: (...args: unknown[]) => void, delay?: number) => {
      if (typeof delay === 'number' && delay >= 1000 && delay < 10_000) {
        return origSetTimeout(fn, 1)
      }
      return origSetTimeout(fn, delay)
    }) as typeof setTimeout)

    const config = makeBaseConfig({
      provider: 'webdav',
      endpoint: 'https://dav.example.com/files',
      accessKeyId: await encrypt('user'),
      secretAccessKey: await encrypt('pass'),
    })
    const methods: string[] = []
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      methods.push(init?.method || 'GET')
      if (init?.method === 'PROPFIND') return Promise.resolve(new Response('', { status: 207 }))
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        }, { once: true })
      })
    }))

    const adapter = new WebDAVAdapter(config, { uploadTimeoutMs: 20 })
    await expect(adapter.upload(makePayload('{"version":10}'))).rejects.toBeInstanceOf(CloudTimeoutError)
    expect(methods).not.toContain('DELETE')
  })

  it('ユーザーによる明示的なキャンセル（AbortSignal）時のみベストエフォートで DELETE を試みる', async () => {
    const config = makeBaseConfig({
      provider: 'webdav',
      endpoint: 'https://dav.example.com/files',
      accessKeyId: await encrypt('user'),
      secretAccessKey: await encrypt('pass'),
    })
    const controller = new AbortController()
    const methods: string[] = []
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      methods.push(init?.method || 'GET')
      if (init?.method === 'PROPFIND') return new Response('', { status: 207 })
      if (init?.method === 'PUT') {
        controller.abort()
        throw new DOMException('Aborted', 'AbortError')
      }
      return new Response('', { status: 204 })
    }))

    const adapter = new WebDAVAdapter(config)
    await expect(adapter.upload(makePayload('{"version":10}'), { signal: controller.signal })).rejects.toThrow()
    expect(methods).toContain('DELETE')
  })

  it('PUT 開始前（PROPFIND 中）のキャンセルでは DELETE を送信しない', async () => {
    const config = makeBaseConfig({
      provider: 'webdav',
      endpoint: 'https://dav.example.com/files',
      accessKeyId: await encrypt('user'),
      secretAccessKey: await encrypt('pass'),
    })
    const controller = new AbortController()
    const methods: string[] = []
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      methods.push(init?.method || 'GET')
      controller.abort()
      throw new DOMException('Aborted', 'AbortError')
    }))

    const adapter = new WebDAVAdapter(config)
    await expect(adapter.upload(makePayload('{"version":10}'), { signal: controller.signal })).rejects.toThrow()
    expect(methods).not.toContain('PUT')
    expect(methods).not.toContain('DELETE')
  })

  it('HTTP 413 時はサイズ超過メッセージを返しリトライ・DELETE を行わない', async () => {
    const config = makeBaseConfig({
      provider: 'webdav',
      endpoint: 'https://dav.example.com/files',
      accessKeyId: await encrypt('user'),
      secretAccessKey: await encrypt('pass'),
    })
    const methods: string[] = []
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      methods.push(init?.method || 'GET')
      if (init?.method === 'PROPFIND') return new Response('', { status: 207 })
      return new Response('Payload Too Large', { status: 413 })
    }))

    await expect(new WebDAVAdapter(config).upload(makePayload('{"version":10}'))).rejects.toThrow('HTTP 413')
    expect(methods.filter(m => m === 'PUT')).toHaveLength(1)
    expect(methods).not.toContain('DELETE')
  })
})

describe('DropboxAdapter', () => {
  it('上限以下では mode: overwrite / autorename: false で単一アップロードする', async () => {
    const config = makeBaseConfig({
      provider: 'dropbox',
      accessKeyId: await encrypt('dbx-token'),
    })
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ path_display: '/tasket-backups/a.json.gz' }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const adapter = new DropboxAdapter(config)
    const remotePath = await adapter.upload(makePayload('abc', 'a.json.gz'))
    expect(remotePath).toBe('/tasket-backups/a.json.gz')
    const arg = JSON.parse(fetchMock.mock.calls[0]![1].headers['Dropbox-API-Arg'])
    expect(arg).toMatchObject({ path: '/tasket-backups/a.json.gz', mode: 'overwrite', autorename: false })
  })

  it('Upload Session で append_v2 応答消失後の 409 incorrect_offset を照合前進し、finish 応答消失時は get_metadata で完了確認する', async () => {
    const config = makeBaseConfig({
      provider: 'dropbox',
      accessKeyId: await encrypt('dbx-token'),
    })
    const raw = new Uint8Array(25)
    for (let i = 0; i < raw.length; i++) raw[i] = i + 1
    const payload = makePayload(raw, 'large.json.gz')
    const expectedHash = await computeDropboxContentHash(payload.blob)

    let appendCallCount = 0
    let finishCallCount = 0
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/upload_session/start')) {
        return new Response(JSON.stringify({ session_id: 'sess-1' }), { status: 200 })
      }
      if (url.endsWith('/upload_session/append_v2')) {
        appendCallCount += 1
        if (appendCallCount === 1) {
          // 1回目はサーバー受理後に応答だけ消失したケースを再現
          throw new TypeError('Response lost')
        }
        // 2回目の再送に対してサーバーは correct_offset = 20（10 + 10）を返す
        return new Response(JSON.stringify({
          error: { '.tag': 'incorrect_offset', 'correct_offset': 20 },
        }), { status: 409 })
      }
      if (url.endsWith('/upload_session/finish')) {
        finishCallCount += 1
        // finish 送信成功後に応答だけ消失
        throw new TypeError('Finish response lost')
      }
      if (url.endsWith('/files/get_metadata')) {
        // サーバー側で既に同パス・同サイズ・同ハッシュで完了済み
        return new Response(JSON.stringify({
          path_display: '/tasket-backups/large.json.gz',
          size: payload.size,
          content_hash: expectedHash,
        }), { status: 200 })
      }
      return new Response('', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    // 閾値10B・チャンク10Bで3チャンク（start:10B -> append_v2:10B -> finish:5B）をテスト
    const adapter = new DropboxAdapter(config, { singleUploadLimit: 10, chunkSize: 10, baseDelayMs: 1 })
    const progressCalls: Array<[number, number | undefined]> = []
    const remotePath = await adapter.upload(payload, {
      onProgress: (loaded, total) => progressCalls.push([loaded, total]),
    })

    expect(remotePath).toBe('/tasket-backups/large.json.gz')
    expect(appendCallCount).toBe(2)
    // get_metadata で完了確認できたため finish は重複再送されない
    expect(finishCallCount).toBe(1)
    expect(progressCalls.at(-1)).toEqual([25, 25])
  })

  it('finish 応答消失後の完了照合で content_hash が欠落している場合は完了扱いせず失敗する', async () => {
    const config = makeBaseConfig({
      provider: 'dropbox',
      accessKeyId: await encrypt('dbx-token'),
    })
    const payload = makePayload(new Uint8Array(25), 'missing-hash.json.gz')

    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/upload_session/start')) {
        return new Response(JSON.stringify({ session_id: 'sess-missing-hash' }), { status: 200 })
      }
      if (url.endsWith('/upload_session/append_v2')) {
        return new Response('', { status: 200 })
      }
      if (url.endsWith('/upload_session/finish')) {
        return new Response(JSON.stringify({ error: { '.tag': 'closed' } }), { status: 409 })
      }
      if (url.endsWith('/files/get_metadata')) {
        // size は一致するが content_hash が欠落している
        return new Response(JSON.stringify({
          path_display: '/tasket-backups/missing-hash.json.gz',
          size: payload.size,
        }), { status: 200 })
      }
      return new Response('', { status: 404 })
    }))

    const adapter = new DropboxAdapter(config, { singleUploadLimit: 10, chunkSize: 10, baseDelayMs: 1 })
    await expect(adapter.upload(payload)).rejects.toThrow('アップロード完了処理に失敗しました')
  })

  it('finish 応答消失後の完了照合で content_hash が不一致の場合は完了扱いせず失敗する', async () => {
    const config = makeBaseConfig({
      provider: 'dropbox',
      accessKeyId: await encrypt('dbx-token'),
    })
    const payload = makePayload(new Uint8Array(25), 'wrong-hash.json.gz')

    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/upload_session/start')) {
        return new Response(JSON.stringify({ session_id: 'sess-wrong-hash' }), { status: 200 })
      }
      if (url.endsWith('/upload_session/append_v2')) {
        return new Response('', { status: 200 })
      }
      if (url.endsWith('/upload_session/finish')) {
        return new Response(JSON.stringify({ error: { '.tag': 'closed' } }), { status: 409 })
      }
      if (url.endsWith('/files/get_metadata')) {
        // size は一致するが content_hash が別ファイルのもの
        return new Response(JSON.stringify({
          path_display: '/tasket-backups/wrong-hash.json.gz',
          size: payload.size,
          content_hash: '0'.repeat(64),
        }), { status: 200 })
      }
      return new Response('', { status: 404 })
    }))

    const adapter = new DropboxAdapter(config, { singleUploadLimit: 10, chunkSize: 10, baseDelayMs: 1 })
    await expect(adapter.upload(payload)).rejects.toThrow('アップロード完了処理に失敗しました')
  })

  it('Upload Session の手動リトライ経路（append_v2）でタイムアウト時に CloudTimeoutError として再試行・送出する', async () => {
    const config = makeBaseConfig({
      provider: 'dropbox',
      accessKeyId: await encrypt('dbx-token'),
    })
    const payload = makePayload(new Uint8Array(25), 'timeout-append.json.gz')
    let appendCalls = 0
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.endsWith('/upload_session/start')) {
        return Promise.resolve(new Response(JSON.stringify({ session_id: 'sess-timeout' }), { status: 200 }))
      }
      if (url.endsWith('/upload_session/append_v2')) {
        appendCalls += 1
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          }, { once: true })
        })
      }
      return Promise.resolve(new Response('', { status: 404 }))
    }))

    const adapter = new DropboxAdapter(config, {
      singleUploadLimit: 10,
      chunkSize: 10,
      chunkTimeoutMs: 20,
      baseDelayMs: 1,
    })
    await expect(adapter.upload(payload)).rejects.toBeInstanceOf(CloudTimeoutError)
    expect(appendCalls).toBe(4) // 初回 + 3リトライ
  })

  it('Upload Session で append_v2 の correct_offset が期待値と不一致なら即座に失敗する', async () => {
    const config = makeBaseConfig({
      provider: 'dropbox',
      accessKeyId: await encrypt('dbx-token'),
    })
    const payload = makePayload(new Uint8Array(25), 'bad-offset.json.gz')
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/upload_session/start')) {
        return new Response(JSON.stringify({ session_id: 'sess-2' }), { status: 200 })
      }
      if (url.endsWith('/upload_session/append_v2')) {
        return new Response(JSON.stringify({
          error: { '.tag': 'incorrect_offset', 'correct_offset': 999 },
        }), { status: 409 })
      }
      return new Response('', { status: 500 })
    }))

    const adapter = new DropboxAdapter(config, { singleUploadLimit: 10, chunkSize: 10, baseDelayMs: 1 })
    await expect(adapter.upload(payload)).rejects.toThrow('アップロードオフセットが一致しません')
  })
})

describe('AzureBlobAdapter', () => {
  it('x-ms-version ヘッダーを付与し、閾値超は決定論的 Put Block + Put Block List で分割アップロードする', async () => {
    const config = makeBaseConfig({
      provider: 'azure-blob',
      bucket: 'tasket-backups',
      accessKeyId: await encrypt('myaccount'),
      secretAccessKey: await encrypt('sv=2023-11-03&sig=abc'),
    })
    const calls: Array<{ url: string, headers: Record<string, string>, body?: unknown }> = []
    let block0Failed = false
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: (init?.headers || {}) as Record<string, string>, body: init?.body })
      // ブロック0の初回送信で 503 を返し冪等リトライを検証
      if (url.includes('comp=block&') && !block0Failed) {
        block0Failed = true
        return new Response('ServerBusy', { status: 503 })
      }
      return new Response('', { status: 201 })
    }))

    const adapter = new AzureBlobAdapter(config, { singleUploadLimit: 10, blockSize: 10 })
    const payload = makePayload(new Uint8Array(25), 'az.json.gz', 'application/gzip')
    const blobName = await adapter.upload(payload)

    expect(blobName).toBe('backups/az.json.gz')
    // 全リクエストに x-ms-version: 2023-11-03 が付与されていること
    for (const call of calls) {
      expect(call.headers['x-ms-version']).toBe(AZURE_API_VERSION)
    }
    // block0(失敗+リトライ) + block1 + block2 + blocklist = 5回
    expect(calls).toHaveLength(5)
    const commitCall = calls.at(-1)!
    expect(commitCall.url).toContain('comp=blocklist')
    expect(commitCall.headers['x-ms-blob-content-type']).toBe('application/gzip')
    expect(String(commitCall.body)).toContain('<BlockList><Latest>')
  })

  it('S3 / Azure ダウンロード応答ヘッダ待機がタイムアウトすると CloudTimeoutError を送出する', async () => {
    const origSetTimeout = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: (...args: unknown[]) => void, delay?: number) => {
      if (typeof delay === 'number' && delay >= 1000 && delay < 10_000) {
        return origSetTimeout(fn, 1)
      }
      return origSetTimeout(fn, delay)
    }) as typeof setTimeout)

    vi.stubGlobal('fetch', makeHangingFetch())

    const s3Config = makeBaseConfig({
      provider: 's3-compatible',
      endpoint: 'https://account.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'my-bucket',
      accessKeyId: await encrypt('AKIA'),
      secretAccessKey: await encrypt('SECRET'),
    })
    const s3Adapter = new S3CompatibleAdapter(s3Config, { downloadIdleTimeoutMs: 20 })
    await expect(s3Adapter.download('tasket-backups/slow.json.gz')).rejects.toBeInstanceOf(CloudTimeoutError)

    const azConfig = makeBaseConfig({
      provider: 'azure-blob',
      bucket: 'tasket-backups',
      accessKeyId: await encrypt('myaccount'),
      secretAccessKey: await encrypt('sv=2023-11-03&sig=abc'),
    })
    const azAdapter = new AzureBlobAdapter(azConfig, { downloadIdleTimeoutMs: 20 })
    await expect(azAdapter.download('backups/slow.json.gz')).rejects.toBeInstanceOf(CloudTimeoutError)
  })
})

describe('レスポンス本文受信中のタイムアウト・キャンセル制御（ヘッダ到着後の通信停止）', () => {
  it('fetchTextWithRetry はヘッダ到着後に本文受信が停止した場合にタイムアウト再試行し、ユーザーキャンセル時は即中断する', async () => {
    let attempts = 0
    const recovered = await fetchTextWithRetry(
      async () => {
        attempts += 1
        if (attempts === 1) {
          return makeStalledBodyResponse(200, '{"partial":')
        }
        return new Response('{"ok":true}', { status: 200 })
      },
      { maxRetries: 2, baseDelayMs: 1, timeoutMs: 25 },
    )
    expect(attempts).toBe(2)
    expect(recovered.text).toBe('{"ok":true}')

    let stalledAttempts = 0
    await expect(
      fetchTextWithRetry(
        async () => {
          stalledAttempts += 1
          return makeStalledBodyResponse(200, '{"partial":')
        },
        { maxRetries: 1, baseDelayMs: 1, timeoutMs: 20 },
      ),
    ).rejects.toBeInstanceOf(CloudTimeoutError)
    expect(stalledAttempts).toBe(2)

    // 本文受信中のユーザーキャンセルはタイムアウトではなく AbortError として即中断する
    const controller = new AbortController()
    let cancelAttempts = 0
    const cancelErr = await fetchTextWithRetry(
      async () => {
        cancelAttempts += 1
        setTimeout(() => controller.abort(), 5)
        return makeStalledBodyResponse(200, '{"partial":')
      },
      { maxRetries: 2, baseDelayMs: 1, timeoutMs: 500, signal: controller.signal },
    ).catch(e => e)

    expect(cancelAttempts).toBe(1)
    expect(isCloudTimeoutError(cancelErr)).toBe(false)
    expect(isBackupAbortError(cancelErr)).toBe(true)
  })

  it('S3CompatibleAdapter の一覧取得およびダウンロードエラー応答の本文停止で CloudTimeoutError となり、本体ダウンロードのアイドルタイムアウトも維持される', async () => {
    const config = makeBaseConfig({
      provider: 's3-compatible',
      endpoint: 'https://account.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'my-bucket',
      accessKeyId: await encrypt('AKIA'),
      secretAccessKey: await encrypt('SECRET'),
    })
    const adapter = new S3CompatibleAdapter(config, {
      metadataTimeoutMs: 20,
      downloadIdleTimeoutMs: 25,
      baseDelayMs: 1,
    })

    // 1. 一覧取得（200 OK ヘッダ後に XML 本文停止）
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => makeStalledBodyResponse(200, '<ListBucketResult>')))
    await expect(adapter.list()).rejects.toBeInstanceOf(CloudTimeoutError)

    // 2. ダウンロードエラー応答（403 ヘッダ後にエラー本文停止）
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => makeStalledBodyResponse(403, '<Error>')))
    await expect(adapter.download('tasket-backups/denied.json.gz')).rejects.toBeInstanceOf(CloudTimeoutError)

    // 3. ダウンロード本体（200 OK ヘッダ後に本文ストリーム停止 -> 既存のアイドルタイムアウト維持）
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => makeStalledBodyResponse(200, '{"a":')))
    const dl = await adapter.download('tasket-backups/stalled.json.gz')
    const reader = dl.stream.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)
    await expect(reader.read()).rejects.toBeInstanceOf(CloudTimeoutError)
  })

  it('WebDAVAdapter の一覧取得およびエラー応答の本文停止で CloudTimeoutError となり DELETE を誤送信しない', async () => {
    const config = makeBaseConfig({
      provider: 'webdav',
      endpoint: 'https://dav.example.com/files',
      accessKeyId: await encrypt('user'),
      secretAccessKey: await encrypt('pass'),
    })
    const adapter = new WebDAVAdapter(config, {
      metadataTimeoutMs: 20,
      uploadTimeoutMs: 20,
      baseDelayMs: 1,
    })

    // 一覧取得（207 ヘッダ後に XML 本文停止）
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => makeStalledBodyResponse(207, '<D:multistatus>')))
    await expect(adapter.list()).rejects.toBeInstanceOf(CloudTimeoutError)

    // PUT 400 エラー応答の本文停止（タイムアウトとなり DELETE は送信されない）
    const methods: string[] = []
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      methods.push(init?.method || 'GET')
      if (init?.method === 'PROPFIND') return new Response('', { status: 207 })
      return makeStalledBodyResponse(400, 'Bad Request partial')
    }))
    await expect(adapter.upload(makePayload('{"version":10}'))).rejects.toBeInstanceOf(CloudTimeoutError)
    expect(methods).not.toContain('DELETE')
  })

  it('DropboxAdapter の一覧取得・append_v2 エラー本文・finish 完了応答の本文停止でタイムアウト／キャンセルが機能する', async () => {
    const config = makeBaseConfig({
      provider: 'dropbox',
      accessKeyId: await encrypt('dbx-token'),
    })
    const raw = new Uint8Array(25)
    for (let i = 0; i < raw.length; i++) raw[i] = i + 1
    const payload = makePayload(raw, 'stalled-finish.json.gz')
    const expectedHash = await computeDropboxContentHash(payload.blob)

    // 1. list_folder（200 OK ヘッダ後に JSON 本文停止）
    const listAdapter = new DropboxAdapter(config, { metadataTimeoutMs: 20, baseDelayMs: 1 })
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => makeStalledBodyResponse(200, '{"entries":[')))
    await expect(listAdapter.list()).rejects.toBeInstanceOf(CloudTimeoutError)

    // 2. finish（200 OK ヘッダ後に JSON 本文停止 -> タイムアウト -> get_metadata で size + content_hash 完了照合して安全復旧）
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/upload_session/start')) {
        return new Response(JSON.stringify({ session_id: 'sess-stalled-finish' }), { status: 200 })
      }
      if (url.endsWith('/upload_session/append_v2')) {
        return new Response('null', { status: 200 })
      }
      if (url.endsWith('/upload_session/finish')) {
        return makeStalledBodyResponse(200, '{"path_display":')
      }
      if (url.endsWith('/files/get_metadata')) {
        return new Response(JSON.stringify({
          path_display: '/tasket-backups/stalled-finish.json.gz',
          size: payload.size,
          content_hash: expectedHash,
        }), { status: 200 })
      }
      return new Response('', { status: 404 })
    }))
    const recoverAdapter = new DropboxAdapter(config, {
      singleUploadLimit: 10,
      chunkSize: 10,
      chunkTimeoutMs: 20,
      metadataTimeoutMs: 20,
      baseDelayMs: 1,
    })
    const confirmed = await recoverAdapter.upload(payload)
    expect(confirmed).toBe('/tasket-backups/stalled-finish.json.gz')

    // 3. finish 本文停止中に未コミット（get_metadata 409）なら CloudTimeoutError で失敗
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/upload_session/start')) {
        return new Response(JSON.stringify({ session_id: 'sess-uncommitted' }), { status: 200 })
      }
      if (url.endsWith('/upload_session/append_v2')) {
        return new Response('null', { status: 200 })
      }
      if (url.endsWith('/upload_session/finish')) {
        return makeStalledBodyResponse(200, '{"path_display":')
      }
      return new Response('', { status: 409 })
    }))
    await expect(recoverAdapter.upload(payload)).rejects.toBeInstanceOf(CloudTimeoutError)

    // 4. finish 本文停止中にユーザーキャンセルした場合は即座に AbortError で中断（リトライしない）
    const controller = new AbortController()
    let finishCalls = 0
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/upload_session/start')) {
        return new Response(JSON.stringify({ session_id: 'sess-cancel-body' }), { status: 200 })
      }
      if (url.endsWith('/upload_session/append_v2')) {
        return new Response('null', { status: 200 })
      }
      if (url.endsWith('/upload_session/finish')) {
        finishCalls += 1
        setTimeout(() => controller.abort(), 5)
        return makeStalledBodyResponse(200, '{"path_display":')
      }
      return new Response('', { status: 404 })
    }))
    const cancelAdapter = new DropboxAdapter(config, {
      singleUploadLimit: 10,
      chunkSize: 10,
      chunkTimeoutMs: 500,
      metadataTimeoutMs: 500,
      baseDelayMs: 1,
    })
    const cancelErr = await cancelAdapter.upload(payload, { signal: controller.signal }).catch(e => e)
    expect(finishCalls).toBe(1)
    expect(isCloudTimeoutError(cancelErr)).toBe(false)
    expect(isBackupAbortError(cancelErr)).toBe(true)

    // 5. append_v2（409 ヘッダ後にエラー本文停止 -> CloudTimeoutError）
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/upload_session/start')) {
        return new Response(JSON.stringify({ session_id: 'sess-stalled-append' }), { status: 200 })
      }
      if (url.endsWith('/upload_session/append_v2')) {
        return makeStalledBodyResponse(409, '{"error":')
      }
      return new Response('', { status: 404 })
    }))
    await expect(recoverAdapter.upload(payload)).rejects.toBeInstanceOf(CloudTimeoutError)
  })

  it('AzureBlobAdapter の一覧取得およびダウンロードエラー応答の本文停止で CloudTimeoutError を送出する', async () => {
    const config = makeBaseConfig({
      provider: 'azure-blob',
      bucket: 'tasket-backups',
      accessKeyId: await encrypt('myaccount'),
      secretAccessKey: await encrypt('sv=2023-11-03&sig=abc'),
    })
    const adapter = new AzureBlobAdapter(config, {
      metadataTimeoutMs: 20,
      downloadIdleTimeoutMs: 25,
      baseDelayMs: 1,
    })

    // 一覧取得（200 OK ヘッダ後に XML 本文停止）
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => makeStalledBodyResponse(200, '<EnumerationResults>')))
    await expect(adapter.list()).rejects.toBeInstanceOf(CloudTimeoutError)

    // ダウンロードエラー応答（404 ヘッダ後にエラー本文停止）
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => makeStalledBodyResponse(404, '<Error>')))
    await expect(adapter.download('backups/missing.json.gz')).rejects.toBeInstanceOf(CloudTimeoutError)
  })
})
