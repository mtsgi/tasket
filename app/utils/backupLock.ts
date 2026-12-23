/**
 * バックアップ・復元・削除操作の排他制御ユーティリティ
 *
 * - 同一タブ内: メモリ上の排他フラグで即時多重実行を防止
 * - 複数タブ間: Web Locks API が利用可能な場合は厳密な排他ロック ('strict') を取得
 * - Web Locks 非対応環境のフォールバック: localStorage リース ('advisory') は
 *   アトミックCASを持たないため厳密な排他制御ではなくベストエフォートの競合抑止として扱う。
 *   データの整合性・原子性は単一 IndexedDB トランザクションおよびカテゴリ再検証で担保する。
 */

export type BackupLockStrength = 'strict' | 'advisory'

export interface BackupLockContext {
  strength: BackupLockStrength
  operation: string
}

export class BackupBusyError extends Error {
  readonly i18nKey: string
  readonly crossTab: boolean

  constructor(i18nKey = '他のバックアップまたは復元処理が実行中です', crossTab = false) {
    super(i18nKey)
    this.name = 'BackupBusyError'
    this.i18nKey = i18nKey
    this.crossTab = crossTab
  }
}

const WEB_LOCK_NAME = 'tasket-backup-exclusive'
const ADVISORY_LOCK_KEY = 'tasket-backup-advisory-lock'
const ADVISORY_LEASE_TTL_MS = 30_000
const ADVISORY_HEARTBEAT_MS = 10_000

let inTabActiveOperation: string | null = null

interface AdvisoryLease {
  ownerId: string
  operation: string
  expiresAt: number
}

function createOwnerId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function readAdvisoryLease(): AdvisoryLease | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(ADVISORY_LOCK_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<AdvisoryLease> | null
    if (
      !parsed
      || typeof parsed.ownerId !== 'string'
      || typeof parsed.operation !== 'string'
      || typeof parsed.expiresAt !== 'number'
    ) {
      return null
    }
    return parsed as AdvisoryLease
  }
  catch {
    return null
  }
}

function writeAdvisoryLease(lease: AdvisoryLease): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(ADVISORY_LOCK_KEY, JSON.stringify(lease))
  }
  catch {
    // ストレージ制限環境ではアドバイザリーリース書き込み失敗を致命扱いにしない
  }
}

function releaseAdvisoryLease(ownerId: string): void {
  if (typeof localStorage === 'undefined') return
  try {
    const current = readAdvisoryLease()
    if (current && current.ownerId === ownerId) {
      localStorage.removeItem(ADVISORY_LOCK_KEY)
    }
  }
  catch {
    // 無視
  }
}

/**
 * 同一タブ内でバックアップ関連操作が実行中かどうかを返す
 */
export function isBackupOperationActive(): boolean {
  return inTabActiveOperation !== null
}

/**
 * 現在の環境が厳密な複数タブ排他（Web Locks API）をサポートしているか判定する
 */
export function supportsStrictCrossTabLock(): boolean {
  return typeof navigator !== 'undefined'
    && Boolean(navigator.locks)
    && typeof navigator.locks.request === 'function'
}

/**
 * バックアップ・復元・削除などの排他処理を実行する。
 *
 * - Web Locks API 対応環境では厳密な複数タブ排他（strength: 'strict'）を取得
 * - 非対応環境では localStorage リースによるベストエフォート抑止（strength: 'advisory'）のみを行い、
 *   厳密な排他制御とは区別して扱う
 */
export async function runWithBackupLock<T>(
  operation: string,
  task: (context: BackupLockContext) => Promise<T>,
): Promise<T> {
  if (inTabActiveOperation !== null) {
    throw new BackupBusyError('他のバックアップまたは復元処理が実行中です', false)
  }

  inTabActiveOperation = operation
  try {
    if (supportsStrictCrossTabLock()) {
      return await navigator.locks.request(
        WEB_LOCK_NAME,
        { mode: 'exclusive', ifAvailable: true },
        async (lock) => {
          if (!lock) {
            throw new BackupBusyError('別タブでバックアップまたは復元処理が実行中です', true)
          }
          return await task({ strength: 'strict', operation })
        },
      )
    }

    // Web Locks 非対応環境: ベストエフォートのアドバイザリーリース（厳密な排他ではない）
    const now = Date.now()
    const existing = readAdvisoryLease()
    if (existing && existing.expiresAt > now) {
      throw new BackupBusyError('別タブでバックアップまたは復元処理が実行中です', true)
    }

    const ownerId = createOwnerId()
    writeAdvisoryLease({
      ownerId,
      operation,
      expiresAt: now + ADVISORY_LEASE_TTL_MS,
    })

    const heartbeat = setInterval(() => {
      const current = readAdvisoryLease()
      if (current && current.ownerId === ownerId) {
        writeAdvisoryLease({
          ownerId,
          operation,
          expiresAt: Date.now() + ADVISORY_LEASE_TTL_MS,
        })
      }
    }, ADVISORY_HEARTBEAT_MS)

    try {
      return await task({ strength: 'advisory', operation })
    }
    finally {
      clearInterval(heartbeat)
      releaseAdvisoryLease(ownerId)
    }
  }
  finally {
    inTabActiveOperation = null
  }
}
