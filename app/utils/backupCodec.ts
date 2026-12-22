/**
 * バックアップ共通コーデック（gzip 圧縮・解凍・マジックバイト判別・サイズ上限監視）
 *
 * - 標準 Web API（CompressionStream / DecompressionStream）のみを使用（ゼロ依存）
 * - 拡張子や HTTP Content-Encoding に依存せず、実データの最初の有効バイトまで走査して形式を判別
 * - エクスポート（圧縮前）・インポート/復元（解凍後）の両方で共通上限 512 MiB を強制
 * - 不正 UTF-8 による U+FFFD 置換を防ぐため TextDecoder('utf-8', { fatal: true }) を使用
 * - 同期 JSON.parse 完了後にイベントループへ制御を戻し、UI からのキャンセル操作を確実に反映する
 */

export type BackupFormat = 'gzip' | 'json'

export type BackupStage
  = | 'reading'
    | 'compressing'
    | 'uploading'
    | 'saving'
    | 'downloading'
    | 'decompressing'
    | 'parsing'
    | 'validating'
    | 'applying'

export interface BackupProgress {
  stage: BackupStage
  /** true の場合は進捗率を算出できないため不定進捗として表示する */
  indeterminate: boolean
  /** indeterminate === false の場合のみ 0〜100 の進捗率を設定 */
  percent?: number
  processedItems?: number
  totalItems?: number
  bytesProcessed?: number
  totalBytes?: number
}

export interface EncodedBackup {
  blob: Blob
  format: BackupFormat
  contentType: 'application/gzip' | 'application/json'
  extension: '.json.gz' | '.json'
  byteSize: number
  uncompressedByteSize: number
  itemCount: number
}

export interface DecodedBackup {
  data: unknown
  detectedFormat: BackupFormat
  compressedByteSize: number
  decompressedByteSize: number
}

export type BackupCodecErrorCode
  = | 'UNSUPPORTED_GZIP'
    | 'INVALID_FORMAT'
    | 'CORRUPTED_GZIP'
    | 'INVALID_UTF8'
    | 'INVALID_JSON'
    | 'SIZE_LIMIT_EXCEEDED'
    | 'ABORTED'

export class BackupCodecError extends Error {
  readonly code: BackupCodecErrorCode
  readonly i18nKey: string

  constructor(code: BackupCodecErrorCode, i18nKey: string, detail?: string) {
    super(detail ? `${i18nKey} (${detail})` : i18nKey)
    this.name = 'BackupCodecError'
    this.code = code
    this.i18nKey = i18nKey
  }
}

/** エクスポート（圧縮前）および復元（解凍後）の共通 UTF-8 バイト上限: 512 MiB */
export const MAX_BACKUP_UNCOMPRESSED_BYTES = 512 * 1024 * 1024

/** クラウド受信／ローカル読込時の圧縮前ストリーム上限: 513 MiB（gzipヘッダ余裕含む） */
export const MAX_COMPRESSED_DOWNLOAD_BYTES = 513 * 1024 * 1024

const GZIP_MAGIC_0 = 0x1F
const GZIP_MAGIC_1 = 0x8B

export function isGzipCompressionSupported(): boolean {
  return typeof CompressionStream === 'function'
}

export function isGzipDecompressionSupported(): boolean {
  return typeof DecompressionStream === 'function'
}

/**
 * イベントループ（マクロタスクキュー）へ制御を1ターン戻し、
 * 同期処理（JSON.parse / prepareBackupData 等）中に発生した UI キャンセルイベントを処理可能にする。
 */
export function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new BackupCodecError('ABORTED', '処理がキャンセルされました')
  }
}

export function isBackupAbortError(error: unknown): boolean {
  if (error instanceof BackupCodecError && error.code === 'ABORTED') return true
  if (error instanceof DOMException && error.name === 'AbortError') return true
  if (error instanceof Error && error.name === 'AbortError') return true
  return false
}

/**
 * 文字列の正確な UTF-8 バイト長を中間バッファ確保なしで計算する。
 * サロゲートペアを 4 バイトとして正しく加算する。
 */
export function utf8ByteLength(value: string): number {
  let bytes = 0
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x80) {
      bytes += 1
    }
    else if (code < 0x800) {
      bytes += 2
    }
    else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xDC00 && next <= 0xDFFF) {
        bytes += 4
        i += 1
      }
      else {
        bytes += 3
      }
    }
    else {
      bytes += 3
    }
  }
  return bytes
}

function isJsonAsciiWhitespace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0A || byte === 0x0D
}

/**
 * バイト列からバックアップ形式を判別する（拡張子や Content-Type に依存しない）。
 * - 0x1f 0x8b -> 'gzip'
 * - 任意 UTF-8 BOM + 任意長の空白/改行の後に '{' -> 'json'
 * - それ以外 -> 'unknown'
 */
export function detectBackupFormatFromBytes(bytes: Uint8Array): BackupFormat | 'unknown' {
  if (bytes.length >= 2 && bytes[0] === GZIP_MAGIC_0 && bytes[1] === GZIP_MAGIC_1) {
    return 'gzip'
  }

  let offset = 0
  // UTF-8 BOM (EF BB BF) をスキップ
  if (
    bytes.length >= 3
    && bytes[0] === 0xEF
    && bytes[1] === 0xBB
    && bytes[2] === 0xBF
  ) {
    offset = 3
  }

  while (offset < bytes.length) {
    const byte = bytes[offset]!
    if (isJsonAsciiWhitespace(byte)) {
      offset += 1
      continue
    }
    return byte === 0x7B ? 'json' : 'unknown'
  }

  return 'unknown'
}

/**
 * ストリーム先頭を固定長で打ち切らず、gzip マジックバイト・UTF-8 BOM・任意長の空白/改行を
 * 考慮しながら最初の有効文字が確定するまで段階的に判定するステートマシン。
 */
class StreamFormatSniffer {
  private readonly head: number[] = []
  private headerResolved = false
  private result: BackupFormat | 'unknown' | 'pending' = 'pending'

  get format(): BackupFormat | 'unknown' | 'pending' {
    return this.result
  }

  feed(chunk: Uint8Array): BackupFormat | 'unknown' | 'pending' {
    if (this.result !== 'pending') return this.result

    for (let i = 0; i < chunk.byteLength; i++) {
      const byte = chunk[i]!
      if (!this.headerResolved) {
        this.head.push(byte)
        if (this.head.length === 1) {
          // 1バイト目: gzip (0x1F) または BOM (0xEF) の可能性があるため後続待ち
          if (byte === GZIP_MAGIC_0 || byte === 0xEF) continue
          this.headerResolved = true
          if (isJsonAsciiWhitespace(byte)) continue
          this.result = byte === 0x7B ? 'json' : 'unknown'
          return this.result
        }
        if (this.head.length === 2) {
          if (this.head[0] === GZIP_MAGIC_0) {
            this.headerResolved = true
            this.result = byte === GZIP_MAGIC_1 ? 'gzip' : 'unknown'
            return this.result
          }
          // head[0] === 0xEF の場合、BOM 2バイト目 (0xBB) なら3バイト目待ち、違えば即 unknown
          if (byte === 0xBB) continue
          this.headerResolved = true
          this.result = 'unknown'
          return this.result
        }
        if (this.head.length === 3) {
          this.headerResolved = true
          if (this.head[0] === 0xEF && this.head[1] === 0xBB && byte === 0xBF) {
            // 有効な UTF-8 BOM を消費完了。以降は空白スキップへ
            continue
          }
          this.result = 'unknown'
          return this.result
        }
      }
      else {
        if (isJsonAsciiWhitespace(byte)) continue
        this.result = byte === 0x7B ? 'json' : 'unknown'
        return this.result
      }
    }

    return this.result
  }

  finalizeEof(): BackupFormat | 'unknown' {
    if (this.result !== 'pending') return this.result
    this.result = 'unknown'
    return this.result
  }
}

export function getBackupFormatMeta(format: BackupFormat): {
  contentType: 'application/gzip' | 'application/json'
  extension: '.json.gz' | '.json'
} {
  if (format === 'gzip') {
    return { contentType: 'application/gzip', extension: '.json.gz' }
  }
  return { contentType: 'application/json', extension: '.json' }
}

export function resolveExportFormat(preferred: BackupFormat): {
  format: BackupFormat
  fellBackFromGzip: boolean
} {
  if (preferred === 'gzip' && !isGzipCompressionSupported()) {
    return { format: 'json', fellBackFromGzip: true }
  }
  return { format: preferred, fellBackFromGzip: false }
}

/**
 * 4 MiB 単位の Blob 配列を先頭から 1 パーツずつ取り出し、
 * 読み出したパーツ参照を即時 null 化（GC 対象化）しながら送出する ReadableStream を生成する。
 */
export function createPopAndDropStream(
  parts: Array<Blob | null>,
  options: {
    totalBytes?: number
    signal?: AbortSignal
    stage?: BackupStage
    onProgress?: (progress: BackupProgress) => void
  } = {},
): ReadableStream<Uint8Array> {
  const { totalBytes, signal, stage = 'compressing', onProgress } = options
  let index = 0
  let bytesProcessed = 0

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        throwIfAborted(signal)

        while (index < parts.length && parts[index] === null) {
          index += 1
        }
        if (index >= parts.length) {
          controller.close()
          return
        }

        const part = parts[index]!
        // 参照解放（GC回収の即時完了を保証するものではないが、到達可能集合から早期に除外する）
        parts[index] = null
        index += 1

        const buffer = await part.arrayBuffer()
        throwIfAborted(signal)

        const bytes = new Uint8Array(buffer)
        bytesProcessed += bytes.byteLength
        controller.enqueue(bytes)

        if (onProgress) {
          if (totalBytes && totalBytes > 0) {
            onProgress({
              stage,
              indeterminate: false,
              percent: Math.min(100, Math.round((bytesProcessed / totalBytes) * 100)),
              bytesProcessed,
              totalBytes,
            })
          }
          else {
            onProgress({
              stage,
              indeterminate: true,
              bytesProcessed,
            })
          }
        }
      }
      catch (error) {
        parts.fill(null)
        controller.error(error)
      }
    },
    cancel() {
      parts.fill(null)
    },
  })
}

/**
 * スナップショット Blob パーツ群を出力ストリームへ変換する（Android ストリーミング出力向け）。
 */
export function encodeBackupPartsToStream(
  parts: Array<Blob | null>,
  meta: { uncompressedBytes: number },
  options: {
    format: BackupFormat
    signal?: AbortSignal
    onProgress?: (progress: BackupProgress) => void
  },
): {
  stream: ReadableStream<Uint8Array>
  format: BackupFormat
  contentType: 'application/gzip' | 'application/json'
  extension: '.json.gz' | '.json'
  fellBackFromGzip: boolean
} {
  const resolved = resolveExportFormat(options.format)
  const formatMeta = getBackupFormatMeta(resolved.format)
  const source = createPopAndDropStream(parts, {
    totalBytes: meta.uncompressedBytes,
    signal: options.signal,
    stage: resolved.format === 'gzip' ? 'compressing' : 'saving',
    onProgress: options.onProgress,
  })

  if (resolved.format === 'gzip') {
    const compressed = source.pipeThrough(new CompressionStream('gzip'))
    return {
      stream: compressed,
      format: 'gzip',
      ...formatMeta,
      fellBackFromGzip: false,
    }
  }

  return {
    stream: source,
    format: 'json',
    ...formatMeta,
    fellBackFromGzip: resolved.fellBackFromGzip,
  }
}

/**
 * スナップショット Blob パーツ群から最終的な EncodedBackup（Blob）を生成する。
 * - 非圧縮 'json': 既存 Blob パーツをそのまま結合し余分なコピーを行わない
 * - 圧縮 'gzip': pop-and-drop ストリームを CompressionStream('gzip') へ流して圧縮 Blob を生成
 */
export async function encodeBackupPartsToBlob(
  parts: Array<Blob | null>,
  meta: { uncompressedBytes: number, itemCount: number },
  options: {
    format: BackupFormat
    signal?: AbortSignal
    onProgress?: (progress: BackupProgress) => void
  },
): Promise<EncodedBackup & { fellBackFromGzip: boolean }> {
  throwIfAborted(options.signal)

  const resolved = resolveExportFormat(options.format)
  const formatMeta = getBackupFormatMeta(resolved.format)

  if (resolved.format === 'json') {
    const validParts = parts.filter((part): part is Blob => part !== null)
    const blob = new Blob(validParts, { type: formatMeta.contentType })
    parts.fill(null)
    return {
      blob,
      format: 'json',
      ...formatMeta,
      byteSize: blob.size,
      uncompressedByteSize: meta.uncompressedBytes,
      itemCount: meta.itemCount,
      fellBackFromGzip: resolved.fellBackFromGzip,
    }
  }

  const { stream } = encodeBackupPartsToStream(parts, meta, {
    format: 'gzip',
    signal: options.signal,
    onProgress: options.onProgress,
  })

  const chunks: Uint8Array[] = []
  const reader = stream.getReader()
  try {
    while (true) {
      throwIfAborted(options.signal)
      const { value, done } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        chunks.push(value)
      }
    }
  }
  catch (error) {
    await reader.cancel().catch(() => {})
    chunks.length = 0
    if (isBackupAbortError(error) || options.signal?.aborted) {
      throw new BackupCodecError('ABORTED', '処理がキャンセルされました')
    }
    throw error
  }
  finally {
    reader.releaseLock()
    parts.fill(null)
  }

  throwIfAborted(options.signal)
  const blob = new Blob(chunks as BlobPart[], { type: formatMeta.contentType })
  chunks.length = 0

  return {
    blob,
    format: 'gzip',
    ...formatMeta,
    byteSize: blob.size,
    uncompressedByteSize: meta.uncompressedBytes,
    itemCount: meta.itemCount,
    fellBackFromGzip: false,
  }
}

function concatUint8Arrays(chunks: Uint8Array[], totalLength: number): Uint8Array {
  const result = new Uint8Array(totalLength)
  let offset = 0
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

async function safeCancelStream(stream: ReadableStream<Uint8Array>): Promise<void> {
  try {
    await stream.cancel()
  }
  catch {
    // すでにロック・終了済みの場合は無視
  }
}

/**
 * ReadableStream からバックアップを読み取り、
 * 1. BOM・任意長の空白/改行を考慮した最初の有効文字までのストリーミング形式判別
 * 2. 受信ストリーム上限（513 MiB）および解凍後上限（512 MiB）のリアルタイム監視
 * 3. 厳格 UTF-8 デコード（fatal: true により不正 UTF-8 の U+FFFD 置換を防止）
 * 4. JSON.parse およびイベントループ制御返却後のキャンセル確認
 * を順に実行する。
 */
export async function decodeBackupStream(
  sourceStream: ReadableStream<Uint8Array>,
  options: {
    contentLength?: number
    maxCompressedBytes?: number
    maxDecompressedBytes?: number
    signal?: AbortSignal
    reportDownloadStage?: boolean
    onProgress?: (progress: BackupProgress) => void
  } = {},
): Promise<DecodedBackup> {
  const maxCompressedBytes = options.maxCompressedBytes ?? MAX_COMPRESSED_DOWNLOAD_BYTES
  const maxDecompressedBytes = options.maxDecompressedBytes ?? MAX_BACKUP_UNCOMPRESSED_BYTES
  const { contentLength, signal, onProgress, reportDownloadStage = false } = options

  throwIfAborted(signal)

  if (contentLength !== undefined && contentLength > maxCompressedBytes) {
    await safeCancelStream(sourceStream)
    throw new BackupCodecError('SIZE_LIMIT_EXCEEDED', 'バックアップファイルのサイズが上限を超えています')
  }

  const reader = sourceStream.getReader()
  const initialChunks: Uint8Array[] = []
  let receivedBytes = 0
  let streamFinishedDuringPeek = false
  const sniffer = new StreamFormatSniffer()
  // 先頭空白が続く間は非圧縮JSON側の上限（maxDecompressedBytes）も超えないよう保護する
  const peekLimit = Math.min(maxCompressedBytes, maxDecompressedBytes)

  try {
    while (sniffer.format === 'pending') {
      throwIfAborted(signal)
      const { value, done } = await reader.read()
      if (done) {
        streamFinishedDuringPeek = true
        sniffer.finalizeEof()
        break
      }
      if (value && value.byteLength > 0) {
        receivedBytes += value.byteLength
        const limitNow = receivedBytes <= 2 ? maxCompressedBytes : peekLimit
        if (receivedBytes > limitNow) {
          await reader.cancel().catch(() => {})
          throw new BackupCodecError('SIZE_LIMIT_EXCEEDED', 'バックアップファイルのサイズが上限を超えています')
        }
        initialChunks.push(value)
        sniffer.feed(value)
      }
    }
  }
  catch (error) {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
    if (error instanceof BackupCodecError) throw error
    if (isBackupAbortError(error) || signal?.aborted) {
      throw new BackupCodecError('ABORTED', '処理がキャンセルされました')
    }
    throw error
  }

  const detectedFormat = sniffer.format === 'pending' ? sniffer.finalizeEof() : sniffer.format
  if (receivedBytes === 0 || detectedFormat === 'unknown') {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
    throw new BackupCodecError('INVALID_FORMAT', '無効なファイル形式です')
  }

  if (detectedFormat === 'gzip' && !isGzipDecompressionSupported()) {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
    throw new BackupCodecError('UNSUPPORTED_GZIP', 'このブラウザは圧縮形式のバックアップの解凍に対応していません')
  }

  // 非圧縮 JSON の場合、受信上限は maxDecompressedBytes と一致させる
  const effectiveInputLimit = detectedFormat === 'json'
    ? Math.min(maxCompressedBytes, maxDecompressedBytes)
    : maxCompressedBytes

  if (receivedBytes > effectiveInputLimit || (detectedFormat === 'json' && contentLength !== undefined && contentLength > maxDecompressedBytes)) {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
    throw new BackupCodecError('SIZE_LIMIT_EXCEEDED', 'バックアップファイルのサイズが上限を超えています')
  }

  // 先読みチャンクを先頭に戻しつつ、受信上限とキャンセルを監視するストリームを構築
  let initialIndex = 0
  const boundedInputStream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        throwIfAborted(signal)
        if (initialIndex < initialChunks.length) {
          const chunk = initialChunks[initialIndex]!
          initialChunks[initialIndex] = new Uint8Array(0)
          initialIndex += 1
          controller.enqueue(chunk)
          if (reportDownloadStage && onProgress) {
            onProgress(
              contentLength && contentLength > 0
                ? {
                    stage: 'downloading',
                    indeterminate: false,
                    percent: Math.min(100, Math.round((receivedBytes / contentLength) * 100)),
                    bytesProcessed: receivedBytes,
                    totalBytes: contentLength,
                  }
                : {
                    stage: 'downloading',
                    indeterminate: true,
                    bytesProcessed: receivedBytes,
                  },
            )
          }
          return
        }

        if (streamFinishedDuringPeek) {
          reader.releaseLock()
          controller.close()
          return
        }

        const { value, done } = await reader.read()
        if (done) {
          reader.releaseLock()
          controller.close()
          return
        }
        if (value && value.byteLength > 0) {
          receivedBytes += value.byteLength
          if (receivedBytes > effectiveInputLimit) {
            await reader.cancel().catch(() => {})
            reader.releaseLock()
            controller.error(new BackupCodecError('SIZE_LIMIT_EXCEEDED', 'バックアップファイルのサイズが上限を超えています'))
            return
          }
          controller.enqueue(value)
          if (reportDownloadStage && onProgress) {
            onProgress(
              contentLength && contentLength > 0
                ? {
                    stage: 'downloading',
                    indeterminate: false,
                    percent: Math.min(100, Math.round((receivedBytes / contentLength) * 100)),
                    bytesProcessed: receivedBytes,
                    totalBytes: contentLength,
                  }
                : {
                    stage: 'downloading',
                    indeterminate: true,
                    bytesProcessed: receivedBytes,
                  },
            )
          }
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
        controller.error(error)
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

  const outputStream = detectedFormat === 'gzip'
    ? boundedInputStream.pipeThrough(new DecompressionStream('gzip'))
    : boundedInputStream

  const outReader = outputStream.getReader()
  const outChunks: Uint8Array[] = []
  let decompressedBytes = 0

  try {
    while (true) {
      throwIfAborted(signal)
      const { value, done } = await outReader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        decompressedBytes += value.byteLength
        if (decompressedBytes > maxDecompressedBytes) {
          await outReader.cancel().catch(() => {})
          throw new BackupCodecError('SIZE_LIMIT_EXCEEDED', 'バックアップファイルのサイズが上限を超えています')
        }
        outChunks.push(value)
        if (detectedFormat === 'gzip' && onProgress) {
          // 解凍後の最終サイズは完了まで不明のため不定進捗として通知
          onProgress({
            stage: 'decompressing',
            indeterminate: true,
            bytesProcessed: decompressedBytes,
          })
        }
      }
    }
  }
  catch (error) {
    await outReader.cancel().catch(() => {})
    outChunks.length = 0
    if (error instanceof BackupCodecError) {
      throw error
    }
    if (error instanceof Error && error.name === 'CloudTimeoutError') {
      throw error
    }
    if (isBackupAbortError(error) || signal?.aborted) {
      throw new BackupCodecError('ABORTED', '処理がキャンセルされました')
    }
    if (detectedFormat === 'gzip') {
      throw new BackupCodecError('CORRUPTED_GZIP', '圧縮ファイルが破損しています', error instanceof Error ? error.message : undefined)
    }
    throw error
  }
  finally {
    outReader.releaseLock()
  }

  throwIfAborted(signal)
  onProgress?.({ stage: 'parsing', indeterminate: true, bytesProcessed: decompressedBytes })

  // 厳格な UTF-8 デコード（fatal: true により不正バイト列の U+FFFD 置換によるデータ破損を防止）
  let combined: Uint8Array | null = concatUint8Arrays(outChunks, decompressedBytes)
  outChunks.length = 0

  let jsonText = ''
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    jsonText = decoder.decode(combined)
  }
  catch (error) {
    throw new BackupCodecError('INVALID_UTF8', 'バックアップファイルの文字コードが不正です', error instanceof Error ? error.message : undefined)
  }
  finally {
    combined = null
  }

  throwIfAborted(signal)

  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  }
  catch (error) {
    throw new BackupCodecError('INVALID_JSON', '無効なファイル形式です', error instanceof Error ? error.message : undefined)
  }
  finally {
    jsonText = ''
  }

  // 同期 JSON.parse 中にキューされた UI キャンセルイベントを処理できるようイベントループへ1ターン譲る
  await yieldToEventLoop()
  throwIfAborted(signal)

  return {
    data: parsed,
    detectedFormat,
    compressedByteSize: receivedBytes,
    decompressedByteSize: decompressedBytes,
  }
}

/**
 * Blob / File からバックアップをデコードする（decodeBackupStream のラッパー）。
 */
export async function decodeBackupBlob(
  source: Blob,
  options: {
    maxCompressedBytes?: number
    maxDecompressedBytes?: number
    signal?: AbortSignal
    onProgress?: (progress: BackupProgress) => void
  } = {},
): Promise<DecodedBackup> {
  const maxCompressedBytes = options.maxCompressedBytes ?? MAX_COMPRESSED_DOWNLOAD_BYTES
  if (source.size > maxCompressedBytes) {
    throw new BackupCodecError('SIZE_LIMIT_EXCEEDED', 'バックアップファイルのサイズが上限を超えています')
  }
  return await decodeBackupStream(source.stream(), {
    contentLength: source.size,
    ...options,
  })
}
