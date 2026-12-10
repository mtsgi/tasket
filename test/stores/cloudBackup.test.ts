import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useCloudBackupStore } from '~/stores/cloudBackup'
import { useStreakStore } from '~/stores/streak'
import { useSettingsStore } from '~/stores/settings'
import { useLockStore } from '~/stores/lock'
import { usePresetsStore } from '~/stores/presets'
import { useRoutinesStore } from '~/stores/routines'
import type { BackupData } from '~/types/cloudBackup'
import type { BaseCloudAdapter } from '~/utils/cloudAdapters/BaseCloudAdapter'
import { addItem, addPreset, deleteDB, getAllDailyActivities, getAllHealthData, getAllItems, getAllPresets, getExpenseCategories, saveCloudBackupConfig, saveDailyActivity, saveHealthData } from '~/utils/db'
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

function mockAdapter(data: unknown): BaseCloudAdapter {
  return {
    upload: vi.fn().mockResolvedValue(remotePath),
    download: vi.fn().mockResolvedValue(data),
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
      amount: 700, time: '12:00', notes: '', created_at: date,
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

  it('支出・カテゴリ・プリセット・表示設定と既存の健康データ・利用履歴を往復できる', async () => {
    await addItem(createExpenseItem({ id: 'lunch', categoryId: 'expense-food' }))
    const preset = {
      id: 'lunch-preset', type: 'expense' as const, categoryId: 'expense-food', title: 'ランチ',
      amount: 700, time: '12:00', notes: 'メモ', created_at: date,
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
    const adapter = mockAdapter(undefined)
    vi.spyOn(store, 'getAdapter').mockReturnValue(adapter)
    await store.backup(configId)
    const payload = vi.mocked(adapter.upload).mock.calls[0]![0]
    expect(payload).toMatchObject({
      version: 10,
      presets: [{ ...preset, created_at: date.toISOString() }],
      expenseCategories: expect.arrayContaining([expect.objectContaining({ id: 'expense-food' })]),
      appSettings: [expect.objectContaining({ expenseCategoryChartType: 'bar' })],
      dailyActivities: [{ date: '2026-10-06', firstOpenedAt: date.toISOString(), dateChangeLine: 0 }],
    })
    vi.mocked(adapter.download).mockResolvedValue(JSON.parse(JSON.stringify(payload)))
    await store.restore(configId, remotePath)
    expect(await getAllItems()).toMatchObject([{ id: 'lunch', categoryId: 'expense-food' }])
    expect(usePresetsStore().presets).toEqual([preset])
    expect(await getAllHealthData()).toMatchObject([health])
    expect(await getAllDailyActivities()).toContainEqual({ date: '2026-10-06', firstOpenedAt: date, dateChangeLine: 0 })
  })
})
