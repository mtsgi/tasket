/**
 * IndexedDB 接続管理および v8 → v10 マイグレーション統合テスト
 * fake-indexeddb を使用して実際の IndexedDB ライフサイクルを検証する
 */
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.unmock('~/utils/db')

async function loadDBModule() {
  return await import('~/utils/db')
}

async function resetIndexedDB(dbName: string) {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(dbName)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
    req.onblocked = () => resolve()
  })
}

/** v8 相当のスキーマとデータを投入した DB を作成して閉じる */
async function seedVersion8DB(dbName: string, version = 8): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(dbName, version)
    req.onupgradeneeded = () => {
      const database = req.result
      if (version >= 9) database.createObjectStore('dailyActivities', { keyPath: 'date' })
      const itemsStore = database.createObjectStore('items', { keyPath: 'id' })
      itemsStore.createIndex('by-scheduled-at', 'scheduled_at')
      itemsStore.createIndex('by-type', 'type')
      itemsStore.createIndex('by-is-completed', 'is_completed')
      itemsStore.createIndex('by-is-important', 'is_important')

      const dayTitlesStore = database.createObjectStore('dayTitles', { keyPath: 'id' })
      dayTitlesStore.createIndex('by-date', 'date')

      const routinesStore = database.createObjectStore('routines', { keyPath: 'id' })
      routinesStore.createIndex('by-yearMonth', 'yearMonth')

      const routineLogsStore = database.createObjectStore('routineLogs', { keyPath: 'id' })
      routineLogsStore.createIndex('by-routineId', 'routineId')
      routineLogsStore.createIndex('by-date', 'date')

      const presetsStore = database.createObjectStore('presets', { keyPath: 'id' })
      presetsStore.createIndex('by-type', 'type')

      database.createObjectStore('appSettings', { keyPath: 'id' })

      const healthDataStore = database.createObjectStore('healthData', { keyPath: 'id' })
      healthDataStore.createIndex('by-date', 'date')

      const cloudBackupConfigsStore = database.createObjectStore('cloudBackupConfigs', { keyPath: 'id' })
      cloudBackupConfigsStore.createIndex('by-provider', 'provider')

      const backupHistoryStore = database.createObjectStore('backupHistory', { keyPath: 'id' })
      backupHistoryStore.createIndex('by-configId', 'configId')
      backupHistoryStore.createIndex('by-status', 'status')
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(
      ['items', 'dayTitles', 'routines', 'routineLogs', 'presets', 'appSettings', 'healthData', 'cloudBackupConfigs', 'backupHistory'],
      'readwrite',
    )
    tx.objectStore('items').put({
      id: 'v8-item-1',
      title: 'v8の既存タスク',
      amount: 1200,
      type: 'expense',
      is_completed: true,
      is_important: true,
      scheduled_at: new Date('2026-10-01T10:00:00Z'),
      executed_at: new Date('2026-10-01T10:30:00Z'),
      created_at: new Date('2026-10-01T09:00:00Z'),
      notes: 'v8メモ',
    })
    tx.objectStore('dayTitles').put({
      id: 'v8-title-1',
      date: '2026-10-01',
      title: 'テストの日',
      created_at: new Date('2026-10-01T09:00:00Z'),
    })
    tx.objectStore('routines').put({
      id: 'v8-routine-1',
      title: '朝のストレッチ',
      yearMonth: '2026-10',
      order: 0,
      created_at: new Date('2026-10-01T08:00:00Z'),
    })
    tx.objectStore('routineLogs').put({
      id: 'v8-log-1',
      routineId: 'v8-routine-1',
      date: '2026-10-01',
      status: 'achieved',
      completed_at: new Date('2026-10-01T08:30:00Z'),
    })
    tx.objectStore('presets').put({
      id: 'v8-preset-1',
      title: 'ランチ',
      time: '12:00',
      type: 'expense',
      amount: 900,
      notes: '',
      created_at: new Date('2026-10-01T08:00:00Z'),
    })
    tx.objectStore('appSettings').put({
      id: 'app-settings',
      tutorialCompleted: true,
      darkMode: true,
      dateChangeLine: 4,
      updated_at: new Date('2026-10-01T08:00:00Z'),
    })
    tx.objectStore('healthData').put({
      id: 'v8-health-1',
      date: '2026-10-01',
      weight: 62.5,
      created_at: new Date('2026-10-01T07:00:00Z'),
      updated_at: new Date('2026-10-01T07:00:00Z'),
    })
    tx.objectStore('cloudBackupConfigs').put({
      id: 'v8-config-1',
      provider: 'webdav',
      name: '既存設定',
      isEnabled: true,
      autoBackup: false,
      created_at: new Date('2026-10-01T07:00:00Z'),
      updated_at: new Date('2026-10-01T07:00:00Z'),
    })
    tx.objectStore('backupHistory').put({
      id: 'v8-history-1',
      configId: 'v8-config-1',
      status: 'success',
      type: 'manual',
      created_at: new Date('2026-10-01T07:00:00Z'),
    })
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })

  db.close()
}

describe('IndexedDB 接続管理と v8 → v10 マイグレーション', () => {
  beforeEach(async () => {
    const dbMod = await loadDBModule()
    dbMod.closeDB()
    await resetIndexedDB(dbMod.DB_NAME)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    const dbMod = await loadDBModule()
    dbMod.closeDB()
    await resetIndexedDB(dbMod.DB_NAME)
  })

  it('既存の v8 データをすべて保持したまま v10 へ移行でき、dailyActivities を利用できる', async () => {
    const dbMod = await loadDBModule()
    await seedVersion8DB(dbMod.DB_NAME)

    const db = await dbMod.getDB()
    expect(db.version).toBe(11)
    expect(db.objectStoreNames.contains('dailyActivities')).toBe(true)
    expect(db.objectStoreNames.contains('expenseCategories')).toBe(true)
    expect(await dbMod.getExpenseCategories()).toHaveLength(8)

    const [items, dayTitles, routines, routineLogs, presets, appSettings, healthData, configs, histories] = await Promise.all([
      dbMod.getAllItems(),
      dbMod.getAllDayTitles(),
      dbMod.getAllRoutines(),
      dbMod.getAllRoutineLogs(),
      dbMod.getAllPresets(),
      dbMod.getAppSettings(),
      dbMod.getAllHealthData(),
      dbMod.getAllCloudBackupConfigs(),
      dbMod.getAllBackupHistory(),
    ])

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: 'v8-item-1',
      title: 'v8の既存タスク',
      is_important: true,
      is_completed: true,
      schedule_mode: 'datetime',
      scheduled_date: null,
    })
    expect(dayTitles).toHaveLength(1)
    expect(dayTitles[0]!.title).toBe('テストの日')
    expect(routines).toHaveLength(1)
    expect(routines[0]!.title).toBe('朝のストレッチ')
    expect(routineLogs).toHaveLength(1)
    expect(routineLogs[0]!.status).toBe('achieved')
    expect(presets).toHaveLength(1)
    expect(presets[0]).toMatchObject({ title: 'ランチ', schedule_mode: 'datetime', time: '12:00' })
    expect(appSettings).toMatchObject({ darkMode: true, dateChangeLine: 4 })
    expect(healthData).toHaveLength(1)
    expect(healthData[0]!.weight).toBe(62.5)
    expect(configs).toHaveLength(1)
    expect(configs[0]!.name).toBe('既存設定')
    expect(histories).toHaveLength(1)
    expect(histories[0]!.status).toBe('success')

    // 新規 dailyActivities ストアへの記録と重複防止
    const createdFirst = await dbMod.recordDailyActivity({
      date: '2026-10-07',
      firstOpenedAt: new Date('2026-10-07T08:00:00Z'),
      dateChangeLine: 4,
    })
    const createdSecond = await dbMod.recordDailyActivity({
      date: '2026-10-07',
      firstOpenedAt: new Date('2026-10-07T09:00:00Z'),
      dateChangeLine: 4,
    })
    expect(createdFirst).toBe(true)
    expect(createdSecond).toBe(false)
    expect(await dbMod.getAllDailyActivities()).toHaveLength(1)
  })

  it('v9 の支出・プリセット・利用履歴をそのまま保持してカテゴリと v11 予定フィールドを追加する', async () => {
    const dbMod = await loadDBModule()
    await seedVersion8DB(dbMod.DB_NAME, 9)
    const old = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbMod.DB_NAME, 9)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const snapshot = await new Promise<Record<string, unknown[]>>((resolve, reject) => {
      const tx = old.transaction([...old.objectStoreNames], 'readwrite')
      tx.objectStore('dailyActivities').put({ date: '2025-12-15', firstOpenedAt: new Date('2025-12-15T08:00:00Z'), dateChangeLine: 4 })
      const data: Record<string, unknown[]> = {}
      for (const name of old.objectStoreNames) {
        const request = tx.objectStore(name).getAll()
        request.onsuccess = () => {
          data[name] = request.result
        }
      }
      tx.oncomplete = () => resolve(data)
      tx.onabort = () => reject(tx.error)
    })
    old.close()
    const upgraded = await dbMod.getDB()
    for (const name of upgraded.objectStoreNames) {
      if (name === 'expenseCategories') continue
      if (name === 'items') {
        expect(await upgraded.getAll(name)).toEqual(
          (snapshot[name] as Record<string, unknown>[]).map(row => ({
            ...row,
            schedule_mode: 'datetime',
            scheduled_date: null,
          })),
        )
      }
      else if (name === 'presets') {
        expect(await upgraded.getAll(name)).toEqual(
          (snapshot[name] as Record<string, unknown>[]).map(row => ({
            ...row,
            schedule_mode: 'datetime',
          })),
        )
      }
      else {
        expect(await upgraded.getAll(name)).toEqual(snapshot[name])
      }
    }
    expect((await dbMod.getAllItems()).every(item => item.categoryId === undefined)).toBe(true)
    expect(await dbMod.getExpenseCategories()).toHaveLength(8)
  })

  it('他タブにより DB アップグレードがブロックされた場合に通知し、解放後に解除して移行完了する', async () => {
    const dbMod = await loadDBModule()
    await seedVersion8DB(dbMod.DB_NAME)

    // 他タブの v8 接続が開いたまま（versionchange で閉じない）状態を再現
    const blockingConn = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbMod.DB_NAME, 8)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })

    const blockedEvents: boolean[] = []
    const unsubscribe = dbMod.subscribeDBBlocked(blocked => blockedEvents.push(blocked))

    try {
      const upgradePromise = dbMod.getDB()

      // blocked イベント発火まで待機
      await vi.waitFor(() => {
        expect(dbMod.isDBUpgradeBlocked()).toBe(true)
      })
      expect(blockedEvents).toEqual([true])

      // 他タブを閉じると自動でアップグレードが進行・完了する
      blockingConn.close()
      const db = await upgradePromise
      expect(db.version).toBe(11)
      expect(dbMod.isDBUpgradeBlocked()).toBe(false)
      expect(blockedEvents).toEqual([true, false])
    }
    finally {
      unsubscribe()
      blockingConn.close()
    }
  })

  it('blocking 発火時に既存接続を閉じてキャッシュをリセットし、他タブのアップグレードを妨げない', async () => {
    const dbMod = await loadDBModule()
    const activeDb = await dbMod.getDB()
    const closeSpy = vi.spyOn(activeDb, 'close')

    // 別タブがより新しいバージョン を開こうとする状況を再現
    const nextDb = await new Promise<IDBDatabase>((resolve, reject) => {
      let blocked = false
      const req = indexedDB.open(dbMod.DB_NAME, dbMod.DB_VERSION + 1)
      req.onblocked = () => {
        blocked = true
      }
      req.onsuccess = () => {
        expect(blocked).toBe(false)
        resolve(req.result)
      }
      req.onerror = () => reject(req.error)
    })

    expect(closeSpy).toHaveBeenCalledTimes(1)
    nextDb.close()
  })

  it('terminated 発火後にキャッシュがリセットされ、次回の getDB() で再接続できる', async () => {
    const dbMod = await loadDBModule()
    const firstDb = await dbMod.getDB()

    // fake-indexeddb の FakeEventTarget に準拠した close イベントでブラウザ異常切断を再現
    const closeEvent = {
      type: 'close',
      initialized: true,
      dispatched: false,
      eventPath: [],
      bubbles: false,
      cancelable: false,
      defaultPrevented: false,
      propagationStopped: false,
      immediatePropagationStopped: false,
      CAPTURING_PHASE: 1,
      AT_TARGET: 2,
      BUBBLING_PHASE: 3,
    } as unknown as Event
    firstDb.dispatchEvent(closeEvent)

    const secondDb = await dbMod.getDB()
    expect(secondDb).not.toBe(firstDb)
    expect(secondDb.version).toBe(11)
  })

  it('接続失敗後にキャッシュがクリアされ、再試行で接続できる', async () => {
    const dbMod = await loadDBModule()

    // 実際の VersionError を発生させるため一時的に新しいバージョンの DB を作成
    const futureDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbMod.DB_NAME, dbMod.DB_VERSION + 1)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    futureDb.close()

    await expect(dbMod.getDB()).rejects.toThrow()
    expect(dbMod.isDBUpgradeBlocked()).toBe(false)

    // 失敗要因を解消するとキャッシュが残らず再試行で接続できる
    await resetIndexedDB(dbMod.DB_NAME)
    const db = await dbMod.getDB()
    expect(db.version).toBe(11)
  })

  it('deleteDB() は他タブでブロックされた場合に成功扱いにせず、解放後に実際の削除を完了する', async () => {
    const dbMod = await loadDBModule()
    await dbMod.addItem({
      id: 'item-to-delete',
      title: '削除対象',
      amount: 0,
      type: 'todo',
      is_completed: false,
      is_important: false,
      schedule_mode: 'datetime',
      scheduled_at: new Date('2026-10-07T10:00:00Z'),
      scheduled_date: null,
      executed_at: null,
      created_at: new Date('2026-10-07T09:00:00Z'),
      notes: '',
    })

    // 別タブの未クローズ接続を再現
    const otherTabConn = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbMod.DB_NAME, dbMod.DB_VERSION)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })

    let settled = false
    const deletePromise = dbMod.deleteDB().then(() => {
      settled = true
    })

    try {
      await vi.waitFor(() => {
        expect(dbMod.isDBUpgradeBlocked()).toBe(true)
      })
      // ブロック中に成功扱い（resolve）されていないこと
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(settled).toBe(false)

      // 他タブを閉じると実際の削除が完了して resolve する
      otherTabConn.close()
      await deletePromise
      expect(settled).toBe(true)
      expect(dbMod.isDBUpgradeBlocked()).toBe(false)

      // 再度開くとデータが空になっていること
      expect(await dbMod.getAllItems()).toEqual([])
    }
    finally {
      otherTabConn.close()
    }
  })

  it('v10 DBで睡眠セッション（sleepSessions）・Health Connect同期メタデータ・利用履歴を同時に永続化・取得できる', async () => {
    const dbMod = await loadDBModule()
    const sleepSessions = [
      { startTime: '2026-10-06T14:30:00.000Z', endTime: '2026-10-06T22:00:00.000Z' },
    ]
    await dbMod.saveHealthData({
      id: 'health-v9-hc',
      date: '2026-10-07',
      weight: 64.5,
      steps: 9800,
      sleepHours: 7.5,
      sleepSessions,
      healthConnectSync: {
        weight: 64.5,
        steps: 9800,
        sleepHours: 7.5,
        sleepSessions,
        syncedAt: '2026-10-07T08:00:00.000Z',
      },
      created_at: new Date('2026-10-07T08:00:00.000Z'),
      updated_at: new Date('2026-10-07T08:00:00.000Z'),
    })
    const createdActivity = await dbMod.recordDailyActivity({
      date: '2026-10-07',
      firstOpenedAt: new Date('2026-10-07T08:00:00.000Z'),
      dateChangeLine: 0,
    })

    expect(createdActivity).toBe(true)
    const savedHealth = await dbMod.getHealthDataByDate('2026-10-07')
    expect(savedHealth?.sleepSessions).toEqual(sleepSessions)
    expect(savedHealth?.healthConnectSync?.steps).toBe(9800)
    const activities = await dbMod.getAllDailyActivities()
    expect(activities).toHaveLength(1)
    expect(activities[0]?.date).toBe('2026-10-07')
  })

  it('v3（v4以前の日課ログ is_completed を含む）から v11 へ安全に移行できる', async () => {
    const dbMod = await loadDBModule()
    const v3 = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbMod.DB_NAME, 3)
      req.onupgradeneeded = () => {
        const database = req.result
        const itemsStore = database.createObjectStore('items', { keyPath: 'id' })
        itemsStore.createIndex('by-scheduled-at', 'scheduled_at')
        itemsStore.createIndex('by-type', 'type')
        itemsStore.createIndex('by-is-completed', 'is_completed')
        const dayTitlesStore = database.createObjectStore('dayTitles', { keyPath: 'id' })
        dayTitlesStore.createIndex('by-date', 'date')
        const routinesStore = database.createObjectStore('routines', { keyPath: 'id' })
        routinesStore.createIndex('by-yearMonth', 'yearMonth')
        const routineLogsStore = database.createObjectStore('routineLogs', { keyPath: 'id' })
        routineLogsStore.createIndex('by-routineId', 'routineId')
        routineLogsStore.createIndex('by-date', 'date')
        const presetsStore = database.createObjectStore('presets', { keyPath: 'id' })
        presetsStore.createIndex('by-type', 'type')
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })

    await new Promise<void>((resolve, reject) => {
      const tx = v3.transaction(['items', 'routineLogs', 'presets'], 'readwrite')
      tx.objectStore('items').put({
        id: 'v3-item',
        title: 'v3タスク',
        amount: 0,
        type: 'todo',
        is_completed: false,
        scheduled_at: new Date('2025-05-01T09:00:00Z'),
        executed_at: null,
        created_at: new Date('2025-05-01T08:00:00Z'),
        notes: '',
      })
      tx.objectStore('routineLogs').put({
        id: 'v3-log-done',
        routineId: 'r1',
        date: '2025-05-01',
        is_completed: true,
        completed_at: new Date('2025-05-01T09:00:00Z'),
      })
      tx.objectStore('routineLogs').put({
        id: 'v3-log-miss',
        routineId: 'r2',
        date: '2025-05-01',
        is_completed: false,
        completed_at: null,
      })
      tx.objectStore('presets').put({
        id: 'v3-preset',
        title: '朝のTODO',
        time: '08:00',
        type: 'todo',
        amount: 0,
        notes: '',
        created_at: new Date('2025-05-01T07:00:00Z'),
      })
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    v3.close()

    const db = await dbMod.getDB()
    expect(db.version).toBe(11)
    const items = await dbMod.getAllItems()
    expect(items).toEqual([expect.objectContaining({
      id: 'v3-item',
      schedule_mode: 'datetime',
      scheduled_date: null,
    })])
    const logs = await dbMod.getAllRoutineLogs()
    expect(logs).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'v3-log-done', status: 'achieved' }),
      expect.objectContaining({ id: 'v3-log-miss', status: 'not_achieved' }),
    ]))
    const presets = await dbMod.getAllPresets()
    expect(presets).toEqual([expect.objectContaining({
      id: 'v3-preset',
      schedule_mode: 'datetime',
      time: '08:00',
    })])
  })

  it('v10 → v11 移行で写真付き大容量レコードを非破壊移行し、新インデックスと専用クエリが動作する', async () => {
    const dbMod = await loadDBModule()
    const largePhoto = `data:image/jpeg;base64,${'QUJDREVGR0hJSktMTU5PUA=='.repeat(4000)}`
    const v10 = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbMod.DB_NAME, 10)
      req.onupgradeneeded = () => {
        const database = req.result
        const itemsStore = database.createObjectStore('items', { keyPath: 'id' })
        itemsStore.createIndex('by-scheduled-at', 'scheduled_at')
        itemsStore.createIndex('by-type', 'type')
        itemsStore.createIndex('by-is-completed', 'is_completed')
        itemsStore.createIndex('by-is-important', 'is_important')
        database.createObjectStore('dayTitles', { keyPath: 'id' }).createIndex('by-date', 'date')
        database.createObjectStore('routines', { keyPath: 'id' }).createIndex('by-yearMonth', 'yearMonth')
        const routineLogsStore = database.createObjectStore('routineLogs', { keyPath: 'id' })
        routineLogsStore.createIndex('by-routineId', 'routineId')
        routineLogsStore.createIndex('by-date', 'date')
        database.createObjectStore('presets', { keyPath: 'id' }).createIndex('by-type', 'type')
        database.createObjectStore('appSettings', { keyPath: 'id' })
        database.createObjectStore('healthData', { keyPath: 'id' }).createIndex('by-date', 'date')
        database.createObjectStore('cloudBackupConfigs', { keyPath: 'id' }).createIndex('by-provider', 'provider')
        const backupHistoryStore = database.createObjectStore('backupHistory', { keyPath: 'id' })
        backupHistoryStore.createIndex('by-configId', 'configId')
        backupHistoryStore.createIndex('by-status', 'status')
        database.createObjectStore('dailyActivities', { keyPath: 'date' })
        database.createObjectStore('expenseCategories', { keyPath: 'id' }).createIndex('by-order', 'order')
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })

    await new Promise<void>((resolve, reject) => {
      const tx = v10.transaction(['items', 'presets', 'expenseCategories'], 'readwrite')
      for (let i = 0; i < 5; i++) {
        tx.objectStore('items').put({
          id: `v10-photo-${i}`,
          title: `写真タスク${i}`,
          amount: 0,
          type: 'todo',
          is_completed: i % 2 === 0,
          is_important: i === 0,
          scheduled_at: new Date(`2026-12-1${i}T10:00:00Z`),
          executed_at: i % 2 === 0 ? new Date(`2026-12-1${i}T11:00:00Z`) : null,
          created_at: new Date(`2026-12-1${i}T08:00:00Z`),
          notes: `メモ${i}`,
          mealLog: { calories: 500 + i, photo: largePhoto },
          photos: [largePhoto],
        })
      }
      tx.objectStore('presets').put({
        id: 'v10-preset',
        title: '定番',
        time: '12:30',
        type: 'todo',
        amount: 0,
        notes: '',
        created_at: new Date('2026-12-01T00:00:00Z'),
      })
      tx.objectStore('expenseCategories').put({
        id: 'expense-food',
        name: '食費',
        color: '#c85d23',
        icon: 'mdi:food',
        order: 0,
      })
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    v10.close()

    const db = await dbMod.getDB()
    expect(db.version).toBe(11)
    const tx = db.transaction('items', 'readonly')
    const store = tx.objectStore('items')
    expect(store.indexNames.contains('by-schedule-mode')).toBe(true)
    expect(store.indexNames.contains('by-scheduled-date')).toBe(true)
    expect(store.indexNames.contains('by-executed-at')).toBe(true)
    await tx.done

    const items = await dbMod.getAllItems()
    expect(items).toHaveLength(5)
    for (const item of items) {
      expect(item.schedule_mode).toBe('datetime')
      expect(item.scheduled_date).toBeNull()
      expect(item.photos).toEqual([largePhoto])
      expect(item.mealLog?.photo).toBe(largePhoto)
    }

    // 日時なし・日付のみアイテムを追加して専用クエリを検証
    await dbMod.addItem({
      id: 'unscheduled-pending',
      title: '日時なし未完了',
      amount: 0,
      type: 'todo',
      is_completed: false,
      is_important: false,
      schedule_mode: 'none',
      scheduled_at: null,
      scheduled_date: null,
      executed_at: null,
      created_at: new Date('2026-12-15T09:00:00'),
      notes: '',
    })
    await dbMod.addItem({
      id: 'unscheduled-done',
      title: '日時なし完了',
      amount: 0,
      type: 'todo',
      is_completed: true,
      is_important: false,
      schedule_mode: 'none',
      scheduled_at: null,
      scheduled_date: null,
      executed_at: new Date(2026, 11, 15, 18, 0, 0),
      created_at: new Date('2026-12-15T08:00:00'),
      notes: '',
    })
    await dbMod.addItem({
      id: 'date-only-15',
      title: '日付のみ',
      amount: 0,
      type: 'todo',
      is_completed: false,
      is_important: false,
      schedule_mode: 'date',
      scheduled_at: null,
      scheduled_date: '2026-12-15',
      executed_at: null,
      created_at: new Date('2026-12-15T07:00:00'),
      notes: '',
    })

    expect((await dbMod.getUnscheduledTodosFromDB()).map(i => i.id).sort()).toEqual(['unscheduled-done', 'unscheduled-pending'])
    expect(await dbMod.getUnscheduledPendingTodoCountFromDB()).toBe(1)
    const dayItems = await dbMod.getItemsByEffectiveDateFromDB('2026-12-15', 0)
    expect(dayItems.map(i => i.id)).toEqual(expect.arrayContaining(['date-only-15', 'unscheduled-done']))
    expect(dayItems.map(i => i.id)).not.toContain('unscheduled-pending')
  })

  it.each([
    ['一般例外', () => new Error('simulated upgrade crash')],
    ['QuotaExceededError', () => new DOMException('storage full', 'QuotaExceededError')],
  ])('v10 → v11 移行途中の %s で versionchange を明示 abort し DB バージョンと既存データをロールバックする', async (_label, makeError) => {
    const dbMod = await loadDBModule()
    const v10 = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbMod.DB_NAME, 10)
      req.onupgradeneeded = () => {
        const database = req.result
        const itemsStore = database.createObjectStore('items', { keyPath: 'id' })
        itemsStore.createIndex('by-scheduled-at', 'scheduled_at')
        itemsStore.createIndex('by-type', 'type')
        itemsStore.createIndex('by-is-completed', 'is_completed')
        itemsStore.createIndex('by-is-important', 'is_important')
        database.createObjectStore('dayTitles', { keyPath: 'id' }).createIndex('by-date', 'date')
        database.createObjectStore('routines', { keyPath: 'id' }).createIndex('by-yearMonth', 'yearMonth')
        const routineLogsStore = database.createObjectStore('routineLogs', { keyPath: 'id' })
        routineLogsStore.createIndex('by-routineId', 'routineId')
        routineLogsStore.createIndex('by-date', 'date')
        database.createObjectStore('presets', { keyPath: 'id' }).createIndex('by-type', 'type')
        database.createObjectStore('appSettings', { keyPath: 'id' })
        database.createObjectStore('healthData', { keyPath: 'id' }).createIndex('by-date', 'date')
        database.createObjectStore('cloudBackupConfigs', { keyPath: 'id' }).createIndex('by-provider', 'provider')
        const backupHistoryStore = database.createObjectStore('backupHistory', { keyPath: 'id' })
        backupHistoryStore.createIndex('by-configId', 'configId')
        backupHistoryStore.createIndex('by-status', 'status')
        database.createObjectStore('dailyActivities', { keyPath: 'date' })
        database.createObjectStore('expenseCategories', { keyPath: 'id' }).createIndex('by-order', 'order')
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })

    await new Promise<void>((resolve, reject) => {
      const tx = v10.transaction(['items', 'presets'], 'readwrite')
      tx.objectStore('items').put({
        id: 'rb-1',
        title: '1件目',
        amount: 0,
        type: 'todo',
        is_completed: false,
        is_important: false,
        scheduled_at: new Date('2026-12-10T10:00:00Z'),
        executed_at: null,
        created_at: new Date('2026-12-10T09:00:00Z'),
        notes: '',
      })
      tx.objectStore('items').put({
        id: 'rb-2',
        title: '2件目',
        amount: 0,
        type: 'todo',
        is_completed: false,
        is_important: false,
        scheduled_at: new Date('2026-12-11T10:00:00Z'),
        executed_at: null,
        created_at: new Date('2026-12-11T09:00:00Z'),
        notes: '',
      })
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    v10.close()

    // 2 件目の cursor.update で失敗を注入
    const { IDBCursor } = await import('fake-indexeddb')
    const originalUpdate = IDBCursor.prototype.update
    let updateCount = 0
    const spy = vi.spyOn(IDBCursor.prototype, 'update').mockImplementation(function (this: IDBCursor, value: unknown) {
      updateCount++
      if (updateCount === 2) {
        throw makeError()
      }
      return originalUpdate.call(this, value)
    })

    await expect(dbMod.getDB()).rejects.toThrow()
    spy.mockRestore()

    // ロールバック確認: DB バージョンは 10 のままで、1件目も未変更であること
    const checkV10 = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbMod.DB_NAME)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    expect(checkV10.version).toBe(10)
    const rawItems = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
      const tx = checkV10.transaction('items', 'readonly')
      const req = tx.objectStore('items').getAll()
      req.onsuccess = () => resolve(req.result as Record<string, unknown>[])
      req.onerror = () => reject(req.error)
    })
    checkV10.close()
    expect(rawItems).toHaveLength(2)
    expect(rawItems.every(r => !('schedule_mode' in r))).toBe(true)

    // 障害解消後の再試行で正常に v11 へ移行完了できること
    const upgraded = await dbMod.getDB()
    expect(upgraded.version).toBe(11)
    expect(await dbMod.getAllItems()).toHaveLength(2)
  })

  it('v11 DB の不正レコードを normalizeItem が黙って修復・隠蔽せず例外を投げる', async () => {
    const dbMod = await loadDBModule()
    const { ItemScheduleError } = await import('~/utils/itemSchedule')
    const db = await dbMod.getDB()

    // 矛盾する v11 レコードを直接書き込む
    const tx = db.transaction('items', 'readwrite')
    await tx.objectStore('items').put({
      id: 'corrupt-v11',
      title: '破損レコード',
      amount: 0,
      type: 'todo',
      is_completed: true,
      is_important: false,
      schedule_mode: 'none',
      scheduled_at: null,
      scheduled_date: null,
      executed_at: null, // 完了済み none なのに null（不正）
      created_at: new Date('2026-12-15T00:00:00Z'),
      notes: '',
    } as unknown as Parameters<typeof dbMod.addItem>[0])
    await tx.done

    await expect(dbMod.getItemById('corrupt-v11')).rejects.toThrow(ItemScheduleError)
    await expect(dbMod.getAllItems()).rejects.toThrow(ItemScheduleError)
  })

  it('複数タブ競合時も単一トランザクションで最新レコードを読み直し、他タブの変更を上書きしない', async () => {
    const dbMod = await loadDBModule()
    const { ItemScheduleTransitionError } = await import('~/utils/itemSchedule')

    await dbMod.addItem({
      id: 'shared-todo',
      title: '初期タイトル',
      amount: 0,
      type: 'todo',
      is_completed: false,
      is_important: false,
      schedule_mode: 'date',
      scheduled_at: null,
      scheduled_date: '2026-12-15',
      executed_at: null,
      created_at: new Date('2026-12-10T09:00:00Z'),
      notes: '初期メモ',
    })

    // タブ B がタイトルと備考を変更し、完了状態（executed_at: null のまま）に変更した想定
    await dbMod.updateItem('shared-todo', { title: 'タブBのタイトル', notes: 'タブBのメモ', is_completed: true })

    // タブ A が重要フラグだけを切り替えても、タブ B のタイトル・メモ・完了状態が失われない
    const toggledImportant = await dbMod.toggleItemImportantInDB('shared-todo')
    expect(toggledImportant).toMatchObject({
      title: 'タブBのタイトル',
      notes: 'タブBのメモ',
      is_completed: true,
      is_important: true,
    })

    // タブ A が「未完了のつもり」で予定解除を送ると、最新 DB 状態（完了済み & executed_at: null）に基づき
    // 暗黙補完せず ItemScheduleTransitionError('NEEDS_COMPLETED_AT') で安全に拒否される
    await expect(dbMod.transitionTodoScheduleInDB('shared-todo', { schedule_mode: 'none' }))
      .rejects.toThrow(ItemScheduleTransitionError)

    // DB 上のレコードは予定解除されずに保護されていること
    const afterFailed = await dbMod.getItemById('shared-todo')
    expect(afterFailed?.schedule_mode).toBe('date')
    expect(afterFailed?.title).toBe('タブBのタイトル')

    // 明示的な完了日時を指定して予定解除すると成功し、他タブのタイトルも維持される
    const explicitAt = new Date('2026-12-15T20:00:00Z')
    const unscheduled = await dbMod.transitionTodoScheduleInDB('shared-todo', {
      schedule_mode: 'none',
      completedAt: explicitAt,
    })
    expect(unscheduled).toMatchObject({
      title: 'タブBのタイトル',
      notes: 'タブBのメモ',
      is_completed: true,
      is_important: true,
      schedule_mode: 'none',
      executed_at: explicitAt,
    })

    // 日時なし完了 TODO を完了取り消しすると executed_at が null に戻り、未完了として有効な状態を保つ
    const uncompleted = await dbMod.toggleItemCompleteInDB('shared-todo')
    expect(uncompleted).toMatchObject({
      schedule_mode: 'none',
      is_completed: false,
      executed_at: null,
    })
  })

  if (process.env.RUN_LARGE_MIGRATION_BENCH === '1') {
    it('約 150MB（150件 × 約1MB写真）の v10 DB を v11 へ非破壊移行し、全件のデータ保持と処理時間を検証する', async () => {
      const dbMod = await loadDBModule()
      const ITEM_COUNT = 150
      const CHUNK_1MB = 'A'.repeat(1024 * 1024 - 64)

      const v10 = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(dbMod.DB_NAME, 10)
        req.onupgradeneeded = () => {
          const database = req.result
          const itemsStore = database.createObjectStore('items', { keyPath: 'id' })
          itemsStore.createIndex('by-scheduled-at', 'scheduled_at')
          itemsStore.createIndex('by-type', 'type')
          itemsStore.createIndex('by-is-completed', 'is_completed')
          itemsStore.createIndex('by-is-important', 'is_important')
          database.createObjectStore('dayTitles', { keyPath: 'id' }).createIndex('by-date', 'date')
          database.createObjectStore('routines', { keyPath: 'id' }).createIndex('by-yearMonth', 'yearMonth')
          const routineLogsStore = database.createObjectStore('routineLogs', { keyPath: 'id' })
          routineLogsStore.createIndex('by-routineId', 'routineId')
          routineLogsStore.createIndex('by-date', 'date')
          database.createObjectStore('presets', { keyPath: 'id' }).createIndex('by-type', 'type')
          database.createObjectStore('appSettings', { keyPath: 'id' })
          database.createObjectStore('healthData', { keyPath: 'id' }).createIndex('by-date', 'date')
          database.createObjectStore('cloudBackupConfigs', { keyPath: 'id' }).createIndex('by-provider', 'provider')
          const backupHistoryStore = database.createObjectStore('backupHistory', { keyPath: 'id' })
          backupHistoryStore.createIndex('by-configId', 'configId')
          backupHistoryStore.createIndex('by-status', 'status')
          database.createObjectStore('dailyActivities', { keyPath: 'date' })
          database.createObjectStore('expenseCategories', { keyPath: 'id' }).createIndex('by-order', 'order')
        }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })

      let totalPhotoBytes = 0
      for (let batch = 0; batch < ITEM_COUNT; batch += 10) {
        await new Promise<void>((resolve, reject) => {
          const tx = v10.transaction(['items'], 'readwrite')
          const store = tx.objectStore('items')
          for (let i = batch; i < Math.min(batch + 10, ITEM_COUNT); i++) {
            const tag = `PHOTO-${String(i).padStart(4, '0')}-`
            const photo = `data:image/jpeg;base64,${tag}${CHUNK_1MB}`
            totalPhotoBytes += photo.length
            store.put({
              id: `v10-large-${i}`,
              title: `大容量写真タスク ${i}`,
              amount: 0,
              type: 'todo',
              is_completed: i % 2 === 0,
              is_important: i % 5 === 0,
              scheduled_at: new Date(2026, 11, 1 + (i % 28), 10, i % 60, 0),
              executed_at: i % 2 === 0 ? new Date(2026, 11, 1 + (i % 28), 11, i % 60, 30, 500) : null,
              created_at: new Date(2026, 11, 1, 8, 0, 0),
              notes: `メモ ${i}`,
              photos: [photo],
            })
          }
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error)
        })
      }
      v10.close()

      const memBefore = process.memoryUsage()
      const startMs = performance.now()
      const db = await dbMod.getDB()
      const elapsedMs = performance.now() - startMs
      const memAfter = process.memoryUsage()

      expect(db.version).toBe(11)

      const readTx = db.transaction('items', 'readonly')
      let cursor = await readTx.objectStore('items').openCursor()
      let verifiedCount = 0
      let verifiedPhotoBytes = 0
      while (cursor) {
        const rec = dbMod.normalizeItem(cursor.value)
        expect(rec.schedule_mode).toBe('datetime')
        expect(rec.scheduled_date).toBeNull()
        expect(rec.photos).toHaveLength(1)
        const idx = Number(rec.id.replace('v10-large-', ''))
        expect(rec.photos![0]!.startsWith(`data:image/jpeg;base64,PHOTO-${String(idx).padStart(4, '0')}-`)).toBe(true)
        verifiedPhotoBytes += rec.photos![0]!.length
        if (idx % 2 === 0) {
          expect(rec.executed_at?.getSeconds()).toBe(30)
          expect(rec.executed_at?.getMilliseconds()).toBe(500)
        }
        verifiedCount++
        cursor = await cursor.continue()
      }
      await readTx.done

      expect(verifiedCount).toBe(ITEM_COUNT)
      expect(verifiedPhotoBytes).toBe(totalPhotoBytes)

      console.info('[v10->v11 150MB benchmark]', JSON.stringify({
        itemCount: verifiedCount,
        totalPhotoMiB: Number((totalPhotoBytes / (1024 * 1024)).toFixed(2)),
        migrationElapsedMs: Number(elapsedMs.toFixed(1)),
        heapUsedBeforeMiB: Number((memBefore.heapUsed / (1024 * 1024)).toFixed(1)),
        heapUsedAfterMiB: Number((memAfter.heapUsed / (1024 * 1024)).toFixed(1)),
        rssAfterMiB: Number((memAfter.rss / (1024 * 1024)).toFixed(1)),
      }))
    }, 120_000)
  }
})
