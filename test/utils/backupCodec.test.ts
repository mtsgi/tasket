import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BackupCodecError,
  decodeBackupBlob,
  decodeBackupStream,
  detectBackupFormatFromBytes,
  encodeBackupPartsToBlob,
  isGzipCompressionSupported,
  resolveExportFormat,
  utf8ByteLength,
} from '~/utils/backupCodec'

function streamFromBytes(bytes: Uint8Array, chunkSize = 1024): ReadableStream<Uint8Array> {
  let offset = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close()
        return
      }
      const next = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength))
      offset += next.byteLength
      controller.enqueue(next)
    },
  })
}

async function gzipBytes(input: Uint8Array): Promise<Uint8Array> {
  const res = new Response(streamFromBytes(input).pipeThrough(new CompressionStream('gzip')))
  return new Uint8Array(await res.arrayBuffer())
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('backupCodec', () => {
  it('utf8ByteLength が ASCII・日本語・絵文字（サロゲートペア）で TextEncoder と一致する', () => {
    const samples = [
      '',
      'hello world',
      '朝食・昼食・夕食メモ',
      '🍱🥗🍰🎉',
      'mix 123 日本語 🍕 {"a":"b"}',
    ]
    const encoder = new TextEncoder()
    for (const sample of samples) {
      expect(utf8ByteLength(sample)).toBe(encoder.encode(sample).byteLength)
    }
  })

  it('先頭バイト列から gzip / JSON（BOM・空白あり） / 不明形式を拡張子非依存で判別する', () => {
    expect(detectBackupFormatFromBytes(new Uint8Array([0x1F, 0x8B, 0x08, 0x00]))).toBe('gzip')
    expect(detectBackupFormatFromBytes(new TextEncoder().encode('{"version":10}'))).toBe('json')
    expect(detectBackupFormatFromBytes(new TextEncoder().encode('  \n\t{"version":10}'))).toBe('json')
    expect(detectBackupFormatFromBytes(new Uint8Array([0xEF, 0xBB, 0xBF, 0x7B, 0x7D]))).toBe('json')
    expect(detectBackupFormatFromBytes(new TextEncoder().encode('not-json'))).toBe('unknown')
    expect(detectBackupFormatFromBytes(new Uint8Array([]))).toBe('unknown')
  })

  it('写真Base64と日本語を含むJSONを gzip 圧縮・解凍して完全往復できる', async () => {
    expect(isGzipCompressionSupported()).toBe(true)
    const sample = {
      version: 10,
      exportedAt: '2026-12-22T00:00:00.000Z',
      items: [{
        id: 'photo-1',
        title: 'ランチ🍱',
        mealLog: {
          photo: `data:image/jpeg;base64,${'ABCD1234'.repeat(500)}`,
        },
      }],
    }
    const rawJson = JSON.stringify(sample)
    const uncompressedBytes = utf8ByteLength(rawJson)
    const parts: Array<Blob | null> = [new Blob([rawJson])]

    const encoded = await encodeBackupPartsToBlob(
      parts,
      { uncompressedBytes, itemCount: 1 },
      { format: 'gzip' },
    )

    expect(encoded.format).toBe('gzip')
    expect(encoded.extension).toBe('.json.gz')
    expect(encoded.contentType).toBe('application/gzip')
    expect(encoded.byteSize).toBeLessThan(uncompressedBytes)
    expect(parts.every(p => p === null)).toBe(true)

    const decoded = await decodeBackupBlob(encoded.blob)
    expect(decoded.detectedFormat).toBe('gzip')
    expect(decoded.decompressedByteSize).toBe(uncompressedBytes)
    expect(decoded.data).toEqual(sample)
  })

  it('HTTP自動解凍済みのプレーンJSONを二重解凍せず正しく復元できる', async () => {
    const raw = JSON.stringify({ version: 10, items: [] })
    const bytes = new TextEncoder().encode(raw)
    // 拡張子に関わらずストリーム先頭が '{' なら非圧縮JSONとしてデコード
    const decoded = await decodeBackupStream(streamFromBytes(bytes))
    expect(decoded.detectedFormat).toBe('json')
    expect(decoded.data).toEqual({ version: 10, items: [] })
  })

  it('不正な UTF-8 バイト列を U+FFFD に置換せず INVALID_UTF8 エラーで拒否する', async () => {
    // '{"a":"' + 不正UTF-8 (0xFF, 0xFE) + '"}'
    const invalidJsonBytes = new Uint8Array([
      0x7B, 0x22, 0x61, 0x22, 0x3A, 0x22, 0xFF, 0xFE, 0x22, 0x7D,
    ])

    await expect(decodeBackupStream(streamFromBytes(invalidJsonBytes))).rejects.toMatchObject({
      name: 'BackupCodecError',
      code: 'INVALID_UTF8',
    })

    // gzip 圧縮された内部に不正 UTF-8 が含まれる場合も同様に拒否
    const gzippedInvalid = await gzipBytes(invalidJsonBytes)
    await expect(decodeBackupStream(streamFromBytes(gzippedInvalid))).rejects.toMatchObject({
      name: 'BackupCodecError',
      code: 'INVALID_UTF8',
    })
  })

  it('破損・途中切断された gzip ファイルを CORRUPTED_GZIP で拒否する', async () => {
    const valid = await gzipBytes(new TextEncoder().encode(JSON.stringify({ version: 10, items: Array.from({ length: 100 }, (_, i) => i) })))
    const truncated = valid.subarray(0, Math.floor(valid.byteLength / 2))

    await expect(decodeBackupStream(streamFromBytes(truncated))).rejects.toMatchObject({
      name: 'BackupCodecError',
      code: 'CORRUPTED_GZIP',
    })
  })

  it('高圧縮データ（gzipボム相当）が解凍上限を超えた瞬間に SIZE_LIMIT_EXCEEDED で中断する', async () => {
    const bigPayload = new TextEncoder().encode(`{"version":10,"pad":"${'A'.repeat(200_000)}"}`)
    const compressed = await gzipBytes(bigPayload)
    expect(compressed.byteLength).toBeLessThan(10_000)

    await expect(
      decodeBackupStream(streamFromBytes(compressed), {
        maxDecompressedBytes: 64 * 1024,
      }),
    ).rejects.toMatchObject({
      name: 'BackupCodecError',
      code: 'SIZE_LIMIT_EXCEEDED',
    })
  })

  it('受信 Content-Length が上限を超過している場合は読み取り前に即遮断する', async () => {
    let pulled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled = true
        controller.enqueue(new TextEncoder().encode('{}'))
        controller.close()
      },
    })

    await expect(
      decodeBackupStream(stream, {
        contentLength: 1024,
        maxCompressedBytes: 512,
      }),
    ).rejects.toMatchObject({
      name: 'BackupCodecError',
      code: 'SIZE_LIMIT_EXCEEDED',
    })
    expect(pulled).toBe(false)
  })

  it('CompressionStream / DecompressionStream 非対応環境ではエクスポートがJSONフォールバックし、gzip読込はUNSUPPORTED_GZIPとなる', async () => {
    const gzipped = await gzipBytes(new TextEncoder().encode('{"version":10,"items":[]}'))
    vi.stubGlobal('CompressionStream', undefined)
    vi.stubGlobal('DecompressionStream', undefined)

    expect(resolveExportFormat('gzip')).toEqual({ format: 'json', fellBackFromGzip: true })

    const encoded = await encodeBackupPartsToBlob(
      [new Blob(['{"version":10,"items":[]}'])],
      { uncompressedBytes: 25, itemCount: 0 },
      { format: 'gzip' },
    )
    expect(encoded.format).toBe('json')
    expect(encoded.fellBackFromGzip).toBe(true)

    await expect(decodeBackupStream(streamFromBytes(gzipped))).rejects.toMatchObject({
      name: 'BackupCodecError',
      code: 'UNSUPPORTED_GZIP',
    })
  })

  it('AbortSignal による中断（同期 JSON.parse 完了直後を含む）で ABORTED エラーを送出する', async () => {
    const controller = new AbortController()
    const raw = new TextEncoder().encode('{"version":10,"items":[]}')
    const origParse = JSON.parse
    vi.spyOn(JSON, 'parse').mockImplementationOnce((text) => {
      const result = origParse(text)
      // 同期 JSON.parse 実行中にキャンセルが発生した状況を再現
      controller.abort()
      return result
    })

    await expect(
      decodeBackupStream(streamFromBytes(raw), { signal: controller.signal }),
    ).rejects.toBeInstanceOf(BackupCodecError)
  })
})
