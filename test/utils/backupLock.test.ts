import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackupBusyError, isBackupOperationActive, runWithBackupLock } from '~/utils/backupLock'

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('backupLock', () => {
  it('同一タブ内での多重実行を即時拒否し、完了後に解放する', async () => {
    let releaseFirst!: () => void
    const first = runWithBackupLock('local-export', async () => {
      expect(isBackupOperationActive()).toBe(true)
      await new Promise<void>((resolve) => {
        releaseFirst = resolve
      })
      return 'done'
    })

    await expect(runWithBackupLock('cloud-backup', async () => 'second')).rejects.toBeInstanceOf(BackupBusyError)
    releaseFirst()
    expect(await first).toBe('done')
    expect(isBackupOperationActive()).toBe(false)
  })

  it('Web Locks API が利用可能な環境では strict 強度でロックを取得し、他タブ競合時は拒否する', async () => {
    const requestMock = vi.fn()
      .mockImplementationOnce(async (_name, _opts, cb) => await cb({ name: 'tasket-backup-exclusive' }))
      .mockImplementationOnce(async (_name, _opts, cb) => await cb(null))

    const originalLocks = navigator.locks
    Object.defineProperty(navigator, 'locks', {
      value: { request: requestMock },
      configurable: true,
    })

    try {
      const strength = await runWithBackupLock('cloud-backup', async ctx => ctx.strength)
      expect(strength).toBe('strict')

      await expect(runWithBackupLock('cloud-restore', async () => 'ok')).rejects.toMatchObject({
        name: 'BackupBusyError',
        crossTab: true,
      })
    }
    finally {
      Object.defineProperty(navigator, 'locks', {
        value: originalLocks,
        configurable: true,
      })
    }
  })

  it('Web Locks 非対応環境では localStorage アドバイザリーリースへフォールバックし、strict とは区別して advisory を返す', async () => {
    const originalLocks = navigator.locks
    Object.defineProperty(navigator, 'locks', {
      value: undefined,
      configurable: true,
    })

    try {
      // 有効期限内の他タブリースが存在する場合は競合として拒否
      localStorage.setItem('tasket-backup-advisory-lock', JSON.stringify({
        ownerId: 'other-tab',
        operation: 'cloud-restore',
        expiresAt: Date.now() + 20_000,
      }))
      await expect(runWithBackupLock('local-export', async () => 'ok')).rejects.toMatchObject({
        name: 'BackupBusyError',
        crossTab: true,
      })

      // 期限切れリースは引き継いで実行可能であり、strength は advisory（厳密排他ではない）
      localStorage.setItem('tasket-backup-advisory-lock', JSON.stringify({
        ownerId: 'crashed-tab',
        operation: 'cloud-restore',
        expiresAt: Date.now() - 1000,
      }))
      const strength = await runWithBackupLock('local-export', async ctx => ctx.strength)
      expect(strength).toBe('advisory')
      expect(localStorage.getItem('tasket-backup-advisory-lock')).toBeNull()
    }
    finally {
      Object.defineProperty(navigator, 'locks', {
        value: originalLocks,
        configurable: true,
      })
    }
  })
})
