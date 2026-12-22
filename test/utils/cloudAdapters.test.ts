import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudBackupConfig, CloudUploadPayload } from '~/types/cloudBackup'
import { S3CompatibleAdapter } from '~/utils/cloudAdapters/S3CompatibleAdapter'
import { WebDAVAdapter } from '~/utils/cloudAdapters/WebDAVAdapter'
import { computeDropboxContentHash, DropboxAdapter } from '~/utils/cloudAdapters/DropboxAdapter'
import { AZURE_API_VERSION, AzureBlobAdapter } from '~/utils/cloudAdapters/AzureBlobAdapter'
import { fetchWithRetry } from '~/utils/cloudAdapters/httpRetry'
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
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
      fn()
      return 0 as unknown as ReturnType<typeof setTimeout>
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
    const adapter = new DropboxAdapter(config, { singleUploadLimit: 10, chunkSize: 10 })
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

    const adapter = new DropboxAdapter(config, { singleUploadLimit: 10, chunkSize: 10 })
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
})
