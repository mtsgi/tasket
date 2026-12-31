import 'fake-indexeddb/auto'
import { IDBObjectStore } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BackupData } from '~/types/cloudBackup'
import { applyBackupData, BackupCategoryConflictError, createBackupData, getBackupCategoryConflicts, prepareBackupData } from '~/utils/backupData'
import { addItem, addPreset, closeDB, deleteDB, getAllItems, getAllPresets, getExpenseCategories } from '~/utils/db'
import { defaultExpenseCategories } from '~/utils/expenseCategories'
import { moveExpenseCategory, saveExpenseCategory } from '~/utils/expenseCategoryDb'
import { createExpenseItem } from '../helpers/factories'

vi.unmock('~/utils/db')

const date = new Date('2026-12-01T00:00:00Z')
const food = 'expense-food'
const other = 'expense-other'
const item = createExpenseItem({ id: 'import-item', categoryId: food, scheduled_at: date, created_at: date })
const preset = {
  id: 'import-preset', type: 'expense' as const, categoryId: food, title: 'Lunch',
  schedule_mode: 'datetime' as const, time: '12:00', amount: 500, notes: '', created_at: date,
}

function fixture(overrides: Partial<BackupData> = {}): BackupData {
  return {
    version: 10,
    exportedAt: date.toISOString(),
    items: [{ ...item, scheduled_at: date.toISOString(), created_at: date.toISOString(), executed_at: null }],
    presets: [{ ...preset, created_at: date.toISOString() }],
    expenseCategories: defaultExpenseCategories,
    ...overrides,
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await deleteDB()
})

describe('JSONとクラウド共通のバックアップ形式', () => {
  it('空の端末にJSONからカテゴリ定義・順序とプリセット本体を復元する', async () => {
    await addItem(item)
    await addPreset(preset)
    await moveExpenseCategory(food, 1)
    const source = await createBackupData()
    await deleteDB()
    await applyBackupData(prepareBackupData(JSON.parse(JSON.stringify(source))), 'merge')

    expect(await getAllItems()).toEqual([item])
    expect(await getAllPresets()).toEqual([preset])
    expect(await getExpenseCategories()).toEqual(source.expenseCategories)
  })

  it.each(['merge', 'replace'] as const)('空のカテゴリ一覧を %s で復元し、起動時に再登録しない', async (mode) => {
    await applyBackupData(prepareBackupData(fixture({ items: [], presets: [], expenseCategories: [] })), mode)
    closeDB()
    expect(await getExpenseCategories()).toEqual([])
  })

  it('プリセットのない旧形式のJSONは既存のプリセット・カテゴリに触れず追加する', async () => {
    await addPreset(preset)
    const { items, exportedAt } = fixture()
    await applyBackupData(prepareBackupData({ version: 9, items, exportedAt }), 'merge')
    expect(await getAllPresets()).toEqual([preset])
    expect(await getExpenseCategories()).toEqual(defaultExpenseCategories)
    expect((await getAllItems())[0]!.categoryId).toBeUndefined()
  })

  it('衝突ごとに別カテゴリ追加と定義更新を選び、既存の割り当てを使い続ける', async () => {
    const local = createExpenseItem({ id: 'local-food', categoryId: food })
    await addItem(local)
    await addItem(createExpenseItem({ id: 'local-other', categoryId: other }))
    const definitions = defaultExpenseCategories.filter(category => [food, other].includes(category.id))
      .map(category => ({ ...category, name: 'Imported ' + category.id, defaultName: undefined }))
    const data = prepareBackupData(fixture({ expenseCategories: definitions }))
    const conflicts = await getBackupCategoryConflicts(data)
    expect(conflicts).toHaveLength(2)
    const resolutions = conflicts.map(conflict => ({
      ...conflict,
      choice: (conflict.incoming.id === food ? 'copy' : 'overwrite') as 'copy' | 'overwrite',
    }))
    await applyBackupData(data, 'merge', resolutions)

    const catalog = await getExpenseCategories()
    const copy = catalog.at(-1)!
    expect(copy).toMatchObject({ name: 'Imported ' + food, order: 8 })
    expect(copy.id).not.toBe(food)
    expect(catalog.find(category => category.id === food)).toEqual(defaultExpenseCategories[0])
    expect(catalog.find(category => category.id === other)).toMatchObject({ name: 'Imported ' + other, order: 7 })
    expect(await getAllItems()).toEqual(expect.arrayContaining([
      local, expect.objectContaining({ id: 'local-other', categoryId: other }), { ...item, categoryId: copy.id },
    ]))
    expect(await getAllPresets()).toEqual([{ ...preset, categoryId: copy.id }])
  })

  it('確認後に定義が変わった場合は再確認を要求し、何も書き込まない', async () => {
    await addItem(createExpenseItem({ id: 'local', categoryId: food }))
    const incoming = prepareBackupData(fixture({
      expenseCategories: defaultExpenseCategories.map(category => category.id === food
        ? { ...category, name: 'Incoming', defaultName: undefined }
        : category),
    }))
    const [conflict] = await getBackupCategoryConflicts(incoming)
    await saveExpenseCategory(food, { name: 'New local name', color: '#123456', icon: 'mdi:food', defaultName: undefined }, false)
    await expect(applyBackupData(incoming, 'merge', [{ ...conflict!, choice: 'overwrite' }])).rejects.toThrow(BackupCategoryConflictError)
    expect(await getAllItems()).toEqual([expect.objectContaining({ id: 'local', categoryId: food })])
    expect(await getAllPresets()).toEqual([])
  })

  it('無効なカテゴリ参照のバックアップを事前に拒否する', () => {
    expect(() => prepareBackupData(fixture({ expenseCategories: [] }))).toThrow('バックアップに支出カテゴリの参照先がありません')
  })

  it('JSONのアイテムIDが競合した場合に定義と既存データを保護する', async () => {
    await addItem(item)
    const definitions = defaultExpenseCategories.map(category => category.id === food
      ? { ...category, name: 'Updated', defaultName: undefined }
      : category)
    const backup = prepareBackupData(fixture({ expenseCategories: definitions }))
    const conflicts = await getBackupCategoryConflicts(backup)
    await expect(applyBackupData(backup, 'merge', conflicts.map(conflict => ({ ...conflict, choice: 'overwrite' })))).rejects.toThrow()
    expect(await getAllItems()).toEqual([item])
    expect(await getExpenseCategories()).toEqual(defaultExpenseCategories)
    expect(await getAllPresets()).toEqual([])
  })

  it('クラウド復元で消去後に失敗しても既存の支出・カテゴリ・プリセットを保護する', async () => {
    await addItem(item)
    await addPreset(preset)
    const put = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'appSettings') throw new DOMException('test', 'QuotaExceededError')
      return put.apply(this, args)
    })
    const backup = prepareBackupData(fixture({
      items: [],
      presets: [],
      expenseCategories: [],
      appSettings: [{ id: 'app-settings', updated_at: date.toISOString() } as NonNullable<BackupData['appSettings']>[number]],
    }))
    await expect(applyBackupData(backup, 'replace')).rejects.toThrow()
    expect(await getAllItems()).toEqual([item])
    expect(await getAllPresets()).toEqual([preset])
    expect(await getExpenseCategories()).toEqual(defaultExpenseCategories)
  })

  it('単一TXカーソル読み出しが写真・全9ストアで createBackupData と完全一致する（背景画像Fileの既存制約を除く）', async () => {
    const photo = `data:image/jpeg;base64,${'ABCDEFGH'.repeat(50)}`
    await addItem({
      id: 'photo-item',
      title: '写真付き食事',
      amount: 0,
      type: 'todo',
      is_completed: false,
      is_important: false,
      schedule_mode: 'datetime',
      scheduled_at: date,
      scheduled_date: null,
      executed_at: null,
      created_at: date,
      notes: '',
      mealLog: { calories: 500, photo, memo: 'メモ🍱' },
      photos: [photo],
    })
    await addPreset(preset)

    const { createBackupSnapshotBlobParts } = await import('~/utils/backupData')
    const { decodeBackupBlob, encodeBackupPartsToBlob } = await import('~/utils/backupCodec')

    const baseline = await createBackupData()
    const snapshot = await createBackupSnapshotBlobParts({ chunkBytes: 128 })
    const encoded = await encodeBackupPartsToBlob(
      snapshot.blobParts,
      { uncompressedBytes: snapshot.uncompressedBytes, itemCount: snapshot.itemCount },
      { format: 'gzip' },
    )
    const decoded = await decodeBackupBlob(encoded.blob)
    const parsed = decoded.data as BackupData

    expect(parsed.version).toBe(11)
    expect(parsed.items).toEqual(baseline.items)
    expect(parsed.presets).toEqual(baseline.presets)
    expect(parsed.expenseCategories).toEqual(baseline.expenseCategories)
    expect(parsed.routines).toEqual(baseline.routines)
    expect(parsed.routineLogs).toEqual(baseline.routineLogs)
    expect(parsed.dayTitles).toEqual(baseline.dayTitles)
    expect(parsed.appSettings).toEqual(baseline.appSettings)
    expect(parsed.healthData).toEqual(baseline.healthData)
    expect(parsed.dailyActivities).toEqual(baseline.dailyActivities)
  })

  it('バックアップ読み出し中に並行してアイテム追加・編集・削除・カテゴリ変更が発生しても時点整合性を保つ', async () => {
    const itemA = createExpenseItem({ id: 'snap-a', title: 'A-initial', categoryId: food, scheduled_at: date, created_at: date })
    const itemB = createExpenseItem({ id: 'snap-b', title: 'B-initial', categoryId: food, scheduled_at: date, created_at: date })
    const itemC = createExpenseItem({ id: 'snap-c', title: 'C-initial', categoryId: other, scheduled_at: date, created_at: date })
    await addItem(itemA)
    await addItem(itemB)
    await addItem(itemC)

    const { createBackupSnapshotBlobParts } = await import('~/utils/backupData')
    const { decodeBackupBlob, encodeBackupPartsToBlob } = await import('~/utils/backupCodec')
    const { deleteItem, updateItem } = await import('~/utils/db')

    // 単一 readonly トランザクション開始と同時に、別操作（別タブ相当）から追加・編集・削除・カテゴリ変更を並行実行
    const snapshotPromise = createBackupSnapshotBlobParts({ chunkBytes: 256 })
    const concurrentMutations = Promise.all([
      updateItem('snap-a', { title: 'A-mutated', categoryId: other }),
      deleteItem('snap-b'),
      addItem(createExpenseItem({ id: 'snap-d', title: 'D-added', categoryId: food, scheduled_at: date, created_at: date })),
      saveExpenseCategory(food, { name: '食費-変更後', color: '#112233', icon: 'mdi:food', defaultName: undefined }, false),
    ])

    const [snapshot] = await Promise.all([snapshotPromise, concurrentMutations])
    const encoded = await encodeBackupPartsToBlob(
      snapshot.blobParts,
      { uncompressedBytes: snapshot.uncompressedBytes, itemCount: snapshot.itemCount },
      { format: 'json' },
    )
    const decoded = (await decodeBackupBlob(encoded.blob)).data as BackupData

    // 開始時点のスナップショット（A/B/C が初期状態で揃い、D は含まれず、カテゴリも変更前）として一貫し、
    // 検証にも必ず合格すること
    expect(() => prepareBackupData(decoded)).not.toThrow()
    expect(decoded.items.map(r => r.id).sort()).toEqual(['snap-a', 'snap-b', 'snap-c'])
    expect(decoded.items.find(r => r.id === 'snap-a')?.title).toBe('A-initial')
    expect(decoded.expenseCategories?.find(c => c.id === food)?.name).toBe('食費')
  })

  it('エクスポート時の上限判定にヘッダー・区切り文字・全9ストアのUTF-8バイト数を含める', async () => {
    await addItem(createExpenseItem({ id: 'limit-item', title: 'テスト日本語', categoryId: food, scheduled_at: date, created_at: date }))
    await addPreset(preset)

    const { createBackupSnapshotBlobParts } = await import('~/utils/backupData')
    const { BackupCodecError } = await import('~/utils/backupCodec')

    const exact = await createBackupSnapshotBlobParts()
    const totalBlobSize = exact.blobParts.reduce((sum, p) => sum + (p?.size ?? 0), 0)
    // 計測した uncompressedBytes が実際の全9ストア UTF-8 合計バイト長と厳密一致する
    expect(exact.uncompressedBytes).toBe(totalBlobSize)

    // ちょうど1バイト足りない上限（全9ストア結合後に超過するケース）でも確実に拒否する
    await expect(
      createBackupSnapshotBlobParts({ maxUncompressedBytes: exact.uncompressedBytes - 1 }),
    ).rejects.toBeInstanceOf(BackupCodecError)
  })

  it('applyBackupData は DB 反映直前に AbortSignal が中断済みなら一切書き込まない', async () => {
    const controller = new AbortController()
    controller.abort()
    const backup = prepareBackupData(fixture())
    await expect(applyBackupData(backup, 'replace', [], { signal: controller.signal })).rejects.toThrow()
    expect(await getAllItems()).toEqual([])
  })

  it('v11 の 3 状態 TODO・3 状態プリセットを非圧縮 JSON と gzip の両方で完全往復できる', async () => {
    const { createBackupSnapshotBlobParts } = await import('~/utils/backupData')
    const { decodeBackupBlob, encodeBackupPartsToBlob } = await import('~/utils/backupCodec')
    const { createUnscheduledTodo, createDateOnlyTodo, createDateTimeTodo, createUnscheduledPreset, createDateOnlyPreset } = await import('../helpers/factories')

    const unscheduledPending = createUnscheduledTodo({ id: 'u-pending', title: 'あとでやる', created_at: date })
    const unscheduledDone = createUnscheduledTodo({
      id: 'u-done',
      title: '予定なしで完了',
      is_completed: true,
      executed_at: new Date('2026-12-05T15:30:00Z'),
      created_at: date,
    })
    const dateOnly = createDateOnlyTodo({
      id: 'd-only',
      title: '時刻未定タスク',
      scheduled_date: '2026-12-10',
      mealLog: { calories: 480, memo: 'サラダ' },
      created_at: date,
    })
    const dateTime = createDateTimeTodo({ id: 'dt-todo', title: '会議', scheduled_at: date, created_at: date })
    const pNone = createUnscheduledPreset({ id: 'p-none', title: '日時なしP', created_at: date })
    const pDate = createDateOnlyPreset({ id: 'p-date', title: '日付のみP', created_at: date })

    for (const row of [unscheduledPending, unscheduledDone, dateOnly, dateTime, item]) {
      await addItem(row)
    }
    for (const p of [pNone, pDate, preset]) {
      await addPreset(p)
    }

    for (const format of ['json', 'gzip'] as const) {
      const snapshot = await createBackupSnapshotBlobParts()
      const encoded = await encodeBackupPartsToBlob(
        snapshot.blobParts,
        { uncompressedBytes: snapshot.uncompressedBytes, itemCount: snapshot.itemCount },
        { format },
      )
      const decoded = await decodeBackupBlob(encoded.blob)
      expect(decoded.detectedFormat).toBe(format)
      expect((decoded.data as BackupData).version).toBe(11)
      const prepared = prepareBackupData(decoded.data)

      await deleteDB()
      await applyBackupData(prepared, 'replace')

      const restoredItems = await getAllItems()
      expect(restoredItems).toEqual(expect.arrayContaining([
        unscheduledPending,
        unscheduledDone,
        dateOnly,
        dateTime,
        item,
      ]))
      const restoredPresets = await getAllPresets()
      expect(restoredPresets).toEqual(expect.arrayContaining([pNone, pDate, preset]))
    }
  })

  it('v10 gzip バックアップを読み込むと全アイテム・プリセットが datetime として安全に取り込まれる', async () => {
    const { decodeBackupBlob, encodeBackupPartsToBlob } = await import('~/utils/backupCodec')
    const legacyV10 = {
      version: 10,
      exportedAt: date.toISOString(),
      items: [{
        id: 'legacy-v10-todo',
        title: 'v10タスク',
        amount: 0,
        type: 'todo',
        is_completed: false,
        is_important: true,
        scheduled_at: date.toISOString(),
        executed_at: null,
        created_at: date.toISOString(),
        notes: 'v10メモ',
      }],
      presets: [{
        id: 'legacy-v10-preset',
        title: 'v10プリセット',
        time: '09:30',
        type: 'todo',
        amount: 0,
        notes: '',
        created_at: date.toISOString(),
      }],
      expenseCategories: defaultExpenseCategories,
    }
    const rawBytes = new TextEncoder().encode(JSON.stringify(legacyV10))
    const encoded = await encodeBackupPartsToBlob(
      [new Blob([rawBytes], { type: 'application/json' })],
      { uncompressedBytes: rawBytes.byteLength, itemCount: 1 },
      { format: 'gzip' },
    )
    const decoded = await decodeBackupBlob(encoded.blob)
    expect(decoded.detectedFormat).toBe('gzip')

    await applyBackupData(prepareBackupData(decoded.data), 'replace')
    const items = await getAllItems()
    expect(items).toEqual([expect.objectContaining({
      id: 'legacy-v10-todo',
      schedule_mode: 'datetime',
      scheduled_at: date,
      scheduled_date: null,
    })])
    const presets = await getAllPresets()
    expect(presets).toEqual([expect.objectContaining({
      id: 'legacy-v10-preset',
      schedule_mode: 'datetime',
      time: '09:30',
    })])
  })

  it('v12 以降や矛盾した v11 バックアップは DB 書き込み前に拒否し既存データを保護する', async () => {
    const { ItemScheduleError } = await import('~/utils/itemSchedule')
    await addItem(item)

    // v12 は拒否
    expect(() => prepareBackupData(fixture({ version: 12 }))).toThrow('無効なファイル形式です')

    // v11 で完了済み none なのに executed_at: null
    expect(() => prepareBackupData({
      version: 11,
      exportedAt: date.toISOString(),
      items: [{
        id: 'bad-v11',
        title: '不正',
        amount: 0,
        type: 'todo',
        is_completed: true,
        is_important: false,
        schedule_mode: 'none',
        scheduled_at: null,
        scheduled_date: null,
        executed_at: null,
        created_at: date.toISOString(),
        notes: '',
      }],
      presets: [],
      expenseCategories: defaultExpenseCategories,
    })).toThrow(ItemScheduleError)

    // v11 で食事ログ付き TODO が none
    expect(() => prepareBackupData({
      version: 11,
      exportedAt: date.toISOString(),
      items: [{
        id: 'bad-meal-v11',
        title: '不正食事',
        amount: 0,
        type: 'todo',
        is_completed: false,
        is_important: false,
        schedule_mode: 'none',
        scheduled_at: null,
        scheduled_date: null,
        executed_at: null,
        created_at: date.toISOString(),
        notes: '',
        mealLog: { calories: 500 },
      }],
      presets: [],
      expenseCategories: defaultExpenseCategories,
    })).toThrow(ItemScheduleError)

    expect(await getAllItems()).toEqual([item])
  })

  it('エクスポート時は生体認証設定を除外し、別端末へクレデンシャルを書き出さない', async () => {
    const { saveAppSettings } = await import('~/utils/db')
    const { createBackupSnapshotBlobParts } = await import('~/utils/backupData')
    await saveAppSettings({
      id: 'app-settings',
      hasSeenTutorial: true,
      lockEnabled: true,
      pinHash: 'pin-hash-123',
      biometricEnabled: true,
      biometricCredentialId: 'secret-webauthn-cred',
      maxAttempts: 5,
      lockTimeout: 0,
      darkMode: false,
      darkModeSync: false,
      backgroundImage: 'none',
      dateChangeLine: 0,
      language: 'ja',
      calendarDisplay: { showExpense: true, showIncome: true, showMainTask: true, showTaskCount: true },
      updated_at: date,
    })

    const exported = await createBackupData()
    expect(exported.appSettings?.[0]).toMatchObject({
      lockEnabled: true,
      pinHash: 'pin-hash-123',
      biometricEnabled: false,
      biometricCredentialId: null,
    })

    const snapshot = await createBackupSnapshotBlobParts()
    const snapshotJson = JSON.parse(await new Blob(snapshot.blobParts.filter((part): part is Blob => part !== null)).text())
    expect(snapshotJson.appSettings?.[0]).toMatchObject({
      lockEnabled: true,
      pinHash: 'pin-hash-123',
      biometricEnabled: false,
      biometricCredentialId: null,
    })
  })

  it.each(['merge', 'replace'] as const)('バックアップ復元（%s）時は旧バックアップ値・ローカル設定にかかわらず生体認証を常に無効化する', async (mode) => {
    const { getAppSettings, saveAppSettings } = await import('~/utils/db')

    // 1. 旧バックアップに biometricEnabled: true が含まれていても復元時は常に無効化される
    await applyBackupData(prepareBackupData(fixture({
      appSettings: [{
        id: 'app-settings',
        hasSeenTutorial: true,
        lockEnabled: true,
        pinHash: 'backup-pin-hash',
        biometricEnabled: true,
        biometricCredentialId: 'legacy-cred-id',
        maxAttempts: 5,
        lockTimeout: 0,
        darkMode: false,
        darkModeSync: false,
        backgroundImage: 'none',
        dateChangeLine: 0,
        language: 'ja',
        calendarDisplay: { showExpense: true, showIncome: true, showMainTask: true, showTaskCount: true },
        updated_at: date.toISOString(),
      }],
    })), mode)

    expect(await getAppSettings()).toMatchObject({
      lockEnabled: true,
      pinHash: 'backup-pin-hash',
      biometricEnabled: false,
      biometricCredentialId: null,
    })

    // 2. appSettingsを含まないバックアップ復元でも、同一端末の既存ローカル生体認証設定は無効化される
    await saveAppSettings({
      id: 'app-settings',
      hasSeenTutorial: true,
      lockEnabled: true,
      pinHash: 'same-device-pin',
      biometricEnabled: true,
      biometricCredentialId: 'local-cred-id',
      maxAttempts: 5,
      lockTimeout: 0,
      darkMode: false,
      darkModeSync: false,
      backgroundImage: 'none',
      dateChangeLine: 0,
      language: 'ja',
      calendarDisplay: { showExpense: true, showIncome: true, showMainTask: true, showTaskCount: true },
      updated_at: date,
    })

    await applyBackupData(prepareBackupData(fixture({ items: [], presets: [], appSettings: undefined })), mode)

    expect(await getAppSettings()).toMatchObject({
      lockEnabled: true,
      pinHash: 'same-device-pin',
      biometricEnabled: false,
      biometricCredentialId: null,
    })
  })
})
