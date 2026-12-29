import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useCloudBackupStore } from '~/stores/cloudBackup'
import { useStreakStore } from '~/stores/streak'
import { useSettingsStore } from '~/stores/settings'
import { useLockStore } from '~/stores/lock'
import { usePresetsStore } from '~/stores/presets'
import { useRoutinesStore } from '~/stores/routines'
import type { BackupData, CloudDownloadResult, CloudUploadPayload } from '~/types/cloudBackup'
import type { BaseCloudAdapter } from '~/utils/cloudAdapters/BaseCloudAdapter'
import { BackupCodecError, decodeBackupBlob } from '~/utils/backupCodec'
import { BackupBusyError } from '~/utils/backupLock'
import { addItem, addPreset, deleteDB, getAllBackupHistory, getAllDailyActivities, getAllHealthData, getAllItems, getAllPresets, getExpenseCategories, saveCloudBackupConfig, saveDailyActivity, saveHealthData } from '~/utils/db'
import { saveExpenseCategory } from '~/utils/expenseCategoryDb'
import { DailyActivityParseError } from '~/utils/streak'
import { createExpenseItem } from '../helpers/factories'

vi.unmock('~/utils/db')

const date = new Date('2026-10-06T08:00:00Z')
const remotePath = '/backup/test.json'
const configId = 'config-1'

function backupFixture(overrides: Partial<BackupData['items'][number]> = {}): BackupData {
  return {
    version: 7,
    exportedAt: date.toISOString(),
    items: [{
      id: 'item-1',
      title: '完了済みTodo',
      type: 'todo',
      amount: 0,
      is_completed: true,
      is_important: true,
      scheduled_at: date.toISOString(),
      executed_at: date.toISOString(),
      created_at: date.toISOString(),
      notes: '',
      ...overrides,
    }],
  }
}

function toDownloadResult(data: unknown): CloudDownloadResult {
  if (data instanceof Blob) {
    return {
      stream: data.stream(),
      contentLength: data.size,
      contentType: data.type || undefined,
    }
  }
  const bytes = new TextEncoder().encode(JSON.stringify(data))
  const blob = new Blob([bytes], { type: 'application/json' })
  return {
    stream: blob.stream(),
    contentLength: blob.size,
    contentType: 'application/json',
  }
}

function mockAdapter(data: unknown): BaseCloudAdapter {
  return {
    upload: vi.fn().mockResolvedValue(remotePath),
    download: vi.fn().mockImplementation(async () => toDownloadResult(data)),
    list: vi.fn().mockResolvedValue([]),
    testConnection: vi.fn().mockResolvedValue(true),
  } as unknown as BaseCloudAdapter
}

describe('クラウドバックアップと復元', () => {
  beforeEach(async () => {
    setActivePinia(createPinia())
    await saveCloudBackupConfig({
      id: configId,
      provider: 's3-compatible',
      name: 'テスト設定',
      isEnabled: true,
      autoBackup: false,
      created_at: date,
      updated_at: date,
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await deleteDB()
  })

  it('復元はID・完了状態・実行日時を保持し、旧形式の欠落フラグを補う', async () => {
    const store = useCloudBackupStore()
    const old = backupFixture({ id: 'old-todo', is_completed: undefined, is_important: undefined, executed_at: null })
    const completed = backupFixture().items[0]!
    const pending = backupFixture({ id: 'pending', is_completed: false, executed_at: null }).items[0]!
    vi.spyOn(store, 'getAdapter').mockReturnValue(mockAdapter({
      ...old,
      version: 1,
      items: [...old.items, completed, pending],
    }))
    await addItem(createExpenseItem({ id: 'local-only' }))
    await store.restore(configId, remotePath)
    const items = await getAllItems()
    expect(items.map(item => item.id)).toEqual(['item-1', 'old-todo', 'pending'])
    expect(items[0]).toMatchObject({ id: 'item-1', is_completed: true, is_important: true, executed_at: date })
    expect(items[1]).toMatchObject({ id: 'old-todo', is_completed: false, is_important: false, executed_at: null })
    expect(items[2]).toMatchObject({ id: 'pending', is_completed: false, executed_at: null })
  })

  it('不正な利用履歴を検証し、既存データを保護する', async () => {
    const original = createExpenseItem({ id: 'local', categoryId: 'expense-food' })
    await addItem(original)
    const store = useCloudBackupStore()
    vi.spyOn(store, 'getAdapter').mockReturnValue(mockAdapter({
      ...backupFixture(),
      dailyActivities: [{ date: 'invalid' }],
    }))
    await expect(store.restore(configId, remotePath)).rejects.toThrow(DailyActivityParseError)
    expect(await getAllItems()).toEqual([original])
    expect(await getExpenseCategories()).toHaveLength(8)
  })

  it('プリセットを含まない旧バックアップを復元し、カテゴリ定義とグラフ設定を保持する', async () => {
    await addPreset({
      id: 'local-preset', type: 'expense', categoryId: 'expense-food', title: 'ランチ',
      schedule_mode: 'datetime', amount: 700, time: '12:00', notes: '', created_at: date,
    })
    await saveExpenseCategory('local-category', { name: '仕事', color: '#111111', icon: 'mdi:tag-outline' }, true)
    await useSettingsStore().setExpenseCategoryChartType('bar')
    await saveDailyActivity({ date: '2000-01-01', firstOpenedAt: new Date('2000-01-01T10:00:00Z'), dateChangeLine: 0 })
    const store = useCloudBackupStore()
    const routines = vi.spyOn(useRoutinesStore(), 'fetchAllRoutines')
    const streak = useStreakStore()
    streak.showDailyModal = true
    vi.spyOn(store, 'getAdapter').mockReturnValue(mockAdapter(backupFixture({ type: 'expense' })))
    await store.restore(configId, remotePath)
    expect(await getAllPresets()).toEqual([])
    expect(await getAllItems()).toEqual([expect.not.objectContaining({ categoryId: expect.any(String) })])
    expect((await getExpenseCategories()).map(category => category.id)).toContain('local-category')
    expect(useSettingsStore().expenseCategoryChartType).toBe('bar')
    expect(streak.dailyActivities.map(activity => activity.date)).not.toContain('2000-01-01')
    expect(streak.showDailyModal).toBe(false)
    expect(routines).toHaveBeenCalledOnce()
  })

  it('復元中の自動チェックインを抑止し、完了後は読み込んだ日付変更線で判定する', async () => {
    const settings = useSettingsStore()
    const streak = useStreakStore()
    const load = vi.spyOn(settings, 'loadSettings').mockImplementationOnce(async () => {
      settings.dateChangeLine = 4
      expect(streak.isAutoCheckInSuspended).toBe(true)
      expect(await streak.checkIn()).toBe(false)
    })
    const store = useCloudBackupStore()
    vi.spyOn(store, 'getAdapter').mockReturnValue(mockAdapter({
      ...backupFixture(),
      appSettings: [{ id: 'app-settings', dateChangeLine: 4, updated_at: date.toISOString() }],
    }))
    await store.restore(configId, remotePath)
    expect(load).toHaveBeenCalledOnce()
    expect(await getAllDailyActivities()).toEqual([expect.objectContaining({ dateChangeLine: 4 })])
    expect(streak.showDailyModal).toBe(false)
    expect(streak.isAutoCheckInSuspended).toBe(false)
  })

  it('ロック中は復元後の自動チェックインを抑止する', async () => {
    const locks = useLockStore()
    locks.enabled = true
    locks.pinHash = 'configured'
    locks.isLocked = true
    const store = useCloudBackupStore()
    vi.spyOn(store, 'getAdapter').mockReturnValue(mockAdapter(backupFixture()))
    await store.restore(configId, remotePath)
    expect(await getAllDailyActivities()).toEqual([])
  })

  it('写真・支出・カテゴリ・プリセット・表示設定・健康データ・利用履歴を gzip 圧縮で往復し実転送サイズを履歴に記録する', async () => {
    const mealPhoto = `data:image/jpeg;base64,${'QUJDREVGR0hJSktMTU5PUA=='.repeat(60)}`
    const albumPhoto = `data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUg=='.repeat(60)}`
    await addItem(createExpenseItem({ id: 'lunch', categoryId: 'expense-food' }))
    await addItem({
      id: 'meal-item',
      title: '写真付き食事',
      amount: 0,
      type: 'todo',
      is_completed: true,
      is_important: false,
      schedule_mode: 'datetime',
      scheduled_at: date,
      scheduled_date: null,
      executed_at: date,
      created_at: date,
      notes: 'メモ',
      mealLog: { calories: 600, photo: mealPhoto, memo: '美味しい' },
      photos: [albumPhoto],
    })
    const preset = {
      id: 'lunch-preset', type: 'expense' as const, categoryId: 'expense-food', title: 'ランチ',
      schedule_mode: 'datetime' as const, amount: 700, time: '12:00', notes: 'メモ', created_at: date,
    }
    await addPreset(preset)
    await useSettingsStore().setExpenseCategoryChartType('bar')
    await saveDailyActivity({ date: '2026-10-06', firstOpenedAt: date, dateChangeLine: 0 })
    const sleepSessions = [{ startTime: '2026-10-05T14:30:00.000Z', endTime: '2026-10-05T22:00:00.000Z' }]
    const health = {
      id: 'health-1',
      date: '2026-10-06',
      sleepHours: 7.5,
      sleepSessions,
      healthConnectSync: { sleepHours: 7.5, sleepSessions, syncedAt: date.toISOString() },
      created_at: date,
      updated_at: date,
    }
    await saveHealthData(health)

    const store = useCloudBackupStore()
    let uploadedPayload: CloudUploadPayload | undefined
    const adapter = {
      upload: vi.fn().mockImplementation(async (payload: CloudUploadPayload) => {
        uploadedPayload = payload
        return `tasket-backups/${payload.filename}`
      }),
      download: vi.fn().mockImplementation(async () => toDownloadResult(uploadedPayload!.blob)),
      list: vi.fn().mockResolvedValue([]),
      testConnection: vi.fn().mockResolvedValue(true),
    } as unknown as BaseCloudAdapter
    vi.spyOn(store, 'getAdapter').mockReturnValue(adapter)

    const history = await store.backup(configId)
    expect(uploadedPayload).toBeDefined()
    expect(uploadedPayload!.filename.endsWith('.json.gz')).toBe(true)
    expect(uploadedPayload!.contentType).toBe('application/gzip')
    expect(history.status).toBe('success')
    expect(history.format).toBe('gzip')
    expect(history.size).toBe(uploadedPayload!.size)
    expect(history.uncompressedSize).toBeGreaterThan(history.size!)
    expect(history.itemCount).toBe(2)

    const decoded = await decodeBackupBlob(uploadedPayload!.blob)
    expect(decoded.detectedFormat).toBe('gzip')
    expect(decoded.data).toMatchObject({
      version: 11,
      presets: [{ ...preset, created_at: date.toISOString() }],
      expenseCategories: expect.arrayContaining([expect.objectContaining({ id: 'expense-food' })]),
      appSettings: [expect.objectContaining({ expenseCategoryChartType: 'bar' })],
      dailyActivities: [{ date: '2026-10-06', firstOpenedAt: date.toISOString(), dateChangeLine: 0 }],
    })

    await store.restore(configId, history.remotePath!)
    const restoredItems = await getAllItems()
    expect(restoredItems).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'lunch', categoryId: 'expense-food' }),
      expect.objectContaining({ id: 'meal-item', mealLog: expect.objectContaining({ photo: mealPhoto }), photos: [albumPhoto] }),
    ]))
    expect(usePresetsStore().presets).toEqual([preset])
    expect(await getAllHealthData()).toMatchObject([health])
    expect(await getAllDailyActivities()).toContainEqual({ date: '2026-10-06', firstOpenedAt: date, dateChangeLine: 0 })
  })

  it('破損した圧縮ファイル受信時にエラーを返し、既存データを破壊しない', async () => {
    const original = createExpenseItem({ id: 'keep-me', categoryId: 'expense-food' })
    await addItem(original)
    const store = useCloudBackupStore()
    const corruptedBlob = new Blob([new Uint8Array([0x1F, 0x8B, 0x08, 0x00, 0xDE, 0xAD, 0xBE, 0xEF])], {
      type: 'application/gzip',
    })
    vi.spyOn(store, 'getAdapter').mockReturnValue(mockAdapter(corruptedBlob))

    await expect(store.restore(configId, 'tasket-backups/broken.json.gz')).rejects.toMatchObject({
      name: 'BackupCodecError',
      code: 'CORRUPTED_GZIP',
    })
    expect(await getAllItems()).toEqual([original])
  })

  it('バックアップ実行中のキャンセルで履歴を failed 記録し、二重実行を排他する', async () => {
    const store = useCloudBackupStore()
    let startedUpload!: () => void
    const uploadStarted = new Promise<void>((resolve) => {
      startedUpload = resolve
    })

    const adapter = {
      upload: vi.fn().mockImplementation((_payload: CloudUploadPayload, opts?: { signal?: AbortSignal }) => {
        startedUpload()
        return new Promise<string>((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
      }),
      download: vi.fn(),
      list: vi.fn(),
      testConnection: vi.fn(),
    } as unknown as BaseCloudAdapter
    vi.spyOn(store, 'getAdapter').mockReturnValue(adapter)

    const firstBackup = store.backup(configId, 'manual')
    await uploadStarted
    expect(store.canCancel).toBe(true)

    // 進行中の二重実行は BackupBusyError で拒否
    await expect(store.backup(configId, 'auto')).rejects.toBeInstanceOf(BackupBusyError)

    expect(store.cancelCurrentOperation()).toBe(true)
    await expect(firstBackup).rejects.toThrow()

    const histories = await getAllBackupHistory()
    expect(histories[0]?.status).toBe('failed')
    expect(store.isOperating).toBe(false)
  })

  it('非圧縮設定（compression: none）の場合は .json としてアップロードする', async () => {
    await saveCloudBackupConfig({
      id: 'plain-config',
      provider: 's3-compatible',
      name: '非圧縮設定',
      isEnabled: true,
      autoBackup: false,
      compression: 'none',
      created_at: date,
      updated_at: date,
    })

    const store = useCloudBackupStore()
    let uploaded: CloudUploadPayload | undefined
    const adapter = {
      upload: vi.fn().mockImplementation(async (payload: CloudUploadPayload) => {
        uploaded = payload
        return `tasket-backups/${payload.filename}`
      }),
      download: vi.fn(),
      list: vi.fn(),
      testConnection: vi.fn(),
    } as unknown as BaseCloudAdapter
    vi.spyOn(store, 'getAdapter').mockReturnValue(adapter)

    const history = await store.backup('plain-config')
    expect(uploaded?.filename.endsWith('.json')).toBe(true)
    expect(uploaded?.contentType).toBe('application/json')
    expect(history.format).toBe('json')
    expect(history.size).toBe(uploaded?.size)
  })

  it('拡張子が .json.gz でも HTTP 自動解凍済みの JSON を二重解凍せず復元できる', async () => {
    const store = useCloudBackupStore()
    vi.spyOn(store, 'getAdapter').mockReturnValue(mockAdapter(backupFixture()))
    await store.restore(configId, 'tasket-backups/auto-decompressed.json.gz')
    expect(await getAllItems()).toHaveLength(1)
  })

  it('BackupCodecError が正しくエクスポート・検証に統合されている', () => {
    expect(new BackupCodecError('INVALID_FORMAT', '無効なファイル形式です').code).toBe('INVALID_FORMAT')
  })

  it('同期 JSON.parse / 検証直後にキューへ積まれたキャンセル操作で DB 反映前に中断し既存データを変更しない', async () => {
    const existing = createExpenseItem({ id: 'preserve-me', categoryId: 'expense-food' })
    await addItem(existing)

    const store = useCloudBackupStore()
    vi.spyOn(store, 'getAdapter').mockReturnValue(mockAdapter(backupFixture({ id: 'should-not-apply' })))

    // JSON.parse 実行中に UI キャンセル（マクロタスク）が積まれる状況を再現
    const origParse = JSON.parse
    vi.spyOn(JSON, 'parse').mockImplementationOnce((text) => {
      const parsed = origParse(text)
      setTimeout(() => {
        store.cancelCurrentOperation()
      }, 0)
      return parsed
    })

    await expect(store.restore(configId, remotePath)).rejects.toThrow()
    expect(await getAllItems()).toEqual([existing])
    expect(store.isOperating).toBe(false)
  })

  it('クラウド通信タイムアウト時に CloudTimeoutError の i18n キーを失敗履歴に記録する', async () => {
    const { CloudTimeoutError } = await import('~/utils/cloudAdapters/httpRetry')
    const store = useCloudBackupStore()
    const adapter = {
      upload: vi.fn().mockRejectedValue(new CloudTimeoutError('30000ms')),
      download: vi.fn(),
      list: vi.fn(),
      testConnection: vi.fn(),
    } as unknown as BaseCloudAdapter
    vi.spyOn(store, 'getAdapter').mockReturnValue(adapter)

    await expect(store.backup(configId, 'manual')).rejects.toBeInstanceOf(CloudTimeoutError)
    const histories = await getAllBackupHistory()
    expect(histories[0]?.status).toBe('failed')
    expect(histories[0]?.error).toBe('クラウドとの通信がタイムアウトしました')
  })

  it('クラウド復元時に同一端末の生体認証状態（Android / WebAuthn）を常に無効化する', async () => {
    const lockStore = useLockStore()
    lockStore.biometricEnabled = true
    lockStore.biometricCredentialId = 'cred-id'
    lockStore.androidBiometricEnabled = true
    const syncSpy = vi.spyOn(lockStore, 'syncBiometricDisabledAfterRestore')

    const store = useCloudBackupStore()
    vi.spyOn(store, 'getAdapter').mockReturnValue(mockAdapter(backupFixture()))
    await store.restore(configId, remotePath)

    expect(syncSpy).toHaveBeenCalledOnce()
    expect(lockStore.biometricEnabled).toBe(false)
    expect(lockStore.biometricCredentialId).toBeNull()
    expect(lockStore.androidBiometricEnabled).toBe(false)
  })
})
