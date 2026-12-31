/**
 * healthData ストアのユニットテスト
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { HealthConnectBusyError, useHealthDataStore } from '~/stores/healthData'
import { createHealthData, resetIdCounter } from '../helpers/factories'

// uuid のモック
vi.mock('uuid', () => ({
  v4: vi.fn(() => 'mock-health-uuid'),
}))

vi.mock('~/utils/healthConnect', async () => {
  const actual = await vi.importActual<typeof import('~/utils/healthConnect')>('~/utils/healthConnect')
  return {
    ...actual,
    readHealthConnectDailyData: vi.fn(),
    readHealthConnectDateRangeData: vi.fn(),
    writeHealthConnectDailyData: vi.fn(),
  }
})

describe('useHealthDataStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetIdCounter()
    vi.clearAllMocks()
  })

  describe('初期状態', () => {
    it('初期状態が正しい', () => {
      const store = useHealthDataStore()
      expect(store.healthDataList).toEqual([])
      expect(store.isLoading).toBe(false)
      expect(store.error).toBeNull()
    })
  })

  describe('getters', () => {
    describe('getHealthDataByDateString', () => {
      it('指定日の健康データを返す', () => {
        const store = useHealthDataStore()
        const data = createHealthData({ date: '2025-12-15', weight: 70 })
        store.healthDataList = [data]

        const result = store.getHealthDataByDateString('2025-12-15')
        expect(result).toBeDefined()
        expect(result!.weight).toBe(70)
      })

      it('存在しない日付はundefinedを返す', () => {
        const store = useHealthDataStore()
        const result = store.getHealthDataByDateString('2025-12-20')
        expect(result).toBeUndefined()
      })
    })

    describe('getPreviousHealthDataByDateString', () => {
      it('指定日より前の直近データを返す', () => {
        const store = useHealthDataStore()
        const older = createHealthData({ date: '2025-12-10', weight: 68 })
        const recent = createHealthData({ date: '2025-12-14', weight: 70 })
        const sameDay = createHealthData({ date: '2025-12-15', weight: 72 })
        store.healthDataList = [older, recent, sameDay]

        const result = store.getPreviousHealthDataByDateString('2025-12-15')
        expect(result).toBeDefined()
        expect(result!.date).toBe('2025-12-14')
      })

      it('前回データがない場合はundefinedを返す', () => {
        const store = useHealthDataStore()
        store.healthDataList = [createHealthData({ date: '2025-12-15', weight: 72 })]

        const result = store.getPreviousHealthDataByDateString('2025-12-15')
        expect(result).toBeUndefined()
      })
    })

    describe('getHealthDataByMonth', () => {
      it('指定月のデータを日付順で返す', () => {
        const store = useHealthDataStore()
        store.healthDataList = [
          createHealthData({ date: '2025-12-20' }),
          createHealthData({ date: '2025-12-05' }),
          createHealthData({ date: '2025-12-15' }),
          createHealthData({ date: '2025-11-30' }), // 前月
        ]

        const result = store.getHealthDataByMonth('2025-12')
        expect(result).toHaveLength(3)
        expect(result[0]!.date).toBe('2025-12-05')
        expect(result[2]!.date).toBe('2025-12-20')
      })
    })

    describe('getMonthlyHealthSummary', () => {
      it('データがない月は空のサマリーを返す', () => {
        const store = useHealthDataStore()
        const result = store.getMonthlyHealthSummary('2025-12')
        expect(result.yearMonth).toBe('2025-12')
        expect(result.recordCount).toBe(0)
      })

      it('平均値を正しく計算する', () => {
        const store = useHealthDataStore()
        store.healthDataList = [
          createHealthData({ date: '2025-12-10', weight: 68, bodyFatPercentage: 18 }),
          createHealthData({ date: '2025-12-20', weight: 72, bodyFatPercentage: 22 }),
        ]

        const result = store.getMonthlyHealthSummary('2025-12')
        expect(result.recordCount).toBe(2)
        expect(result.avgWeight).toBe(70) // (68 + 72) / 2
        expect(result.avgBodyFatPercentage).toBe(20) // (18 + 22) / 2
      })

      it('合計値を正しく計算する', () => {
        const store = useHealthDataStore()
        store.healthDataList = [
          createHealthData({ date: '2025-12-10', steps: 8000, exerciseMinutes: 30 }),
          createHealthData({ date: '2025-12-20', steps: 10000, exerciseMinutes: 45 }),
        ]

        const result = store.getMonthlyHealthSummary('2025-12')
        expect(result.totalSteps).toBe(18000)
        expect(result.totalExerciseMinutes).toBe(75)
      })

      it('前月との比較を正しく計算する', () => {
        const store = useHealthDataStore()
        store.healthDataList = [
          // 11月のデータ（前月）
          createHealthData({ date: '2025-11-15', weight: 72 }),
          // 12月のデータ（当月）
          createHealthData({ date: '2025-12-15', weight: 70 }),
        ]

        const result = store.getMonthlyHealthSummary('2025-12')
        expect(result.weightChange).toBe(-2) // 70 - 72 = -2
      })
    })
  })

  describe('actions', () => {
    describe('fetchHealthData', () => {
      it('DBから全健康データを取得する', async () => {
        const { getAllHealthData } = await import('~/utils/db')
        const mockData = [createHealthData()]
        vi.mocked(getAllHealthData).mockResolvedValue(mockData)

        const store = useHealthDataStore()
        await store.fetchHealthData()

        expect(store.healthDataList).toEqual(mockData)
        expect(store.isLoading).toBe(false)
      })
    })

    describe('saveHealthDataItem', () => {
      it('新しい健康データを保存する', async () => {
        const { getHealthDataByDate, saveHealthData } = await import('~/utils/db')
        vi.mocked(getHealthDataByDate).mockResolvedValue(undefined)

        const store = useHealthDataStore()
        const result = await store.saveHealthDataItem({
          date: '2025-12-15',
          weight: 70,
        })

        expect(saveHealthData).toHaveBeenCalledOnce()
        expect(result.date).toBe('2025-12-15')
        expect(result.weight).toBe(70)
        expect(store.healthDataList).toHaveLength(1)
      })

      it('既存データを更新する', async () => {
        const { getHealthDataByDate, saveHealthData } = await import('~/utils/db')
        const existing = createHealthData({ id: 'existing-id', date: '2025-12-15', weight: 68 })
        vi.mocked(getHealthDataByDate).mockResolvedValue(existing)

        const store = useHealthDataStore()
        store.healthDataList = [existing]

        const result = await store.saveHealthDataItem({
          date: '2025-12-15',
          weight: 70,
        })

        expect(saveHealthData).toHaveBeenCalledOnce()
        expect(result.id).toBe('existing-id')
        expect(result.weight).toBe(70)
      })

      it('睡眠セッション（sleepSessions）が指定された場合に正規化してsleepHoursを自動計算する', async () => {
        const { getHealthDataByDate, saveHealthData } = await import('~/utils/db')
        vi.mocked(getHealthDataByDate).mockResolvedValue(undefined)

        const store = useHealthDataStore()
        const result = await store.saveHealthDataItem({
          date: '2025-12-15',
          sleepSessions: [
            { startTime: '23:30', endTime: '07:00' },
          ],
        })

        expect(saveHealthData).toHaveBeenCalledOnce()
        expect(result.sleepHours).toBe(7.5)
        expect(result.sleepSessions).toHaveLength(1)
      })
    })

    describe('deleteHealthDataItem', () => {
      it('健康データを削除する', async () => {
        const { deleteHealthData } = await import('~/utils/db')

        const store = useHealthDataStore()
        store.healthDataList = [
          createHealthData({ id: 'health-1' }),
          createHealthData({ id: 'health-2' }),
        ]

        await store.deleteHealthDataItem('health-1')

        expect(deleteHealthData).toHaveBeenCalledWith('health-1')
        expect(store.healthDataList).toHaveLength(1)
        expect(store.healthDataList[0]!.id).toBe('health-2')
      })
    })

    describe('fetchHealthData 重複排除と世代管理', () => {
      it('同時呼び出し時は in-flight Promise を共有し DB 取得を 1 回に集約する', async () => {
        const { getAllHealthData } = await import('~/utils/db')
        let resolveFetch!: (list: ReturnType<typeof createHealthData>[]) => void
        vi.mocked(getAllHealthData).mockImplementationOnce(() => new Promise((resolve) => {
          resolveFetch = resolve
        }))

        const store = useHealthDataStore()
        const p1 = store.fetchHealthData()
        const p2 = store.fetchHealthData()
        const p3 = store.fetchHealthData()
        const fetched = [createHealthData({ id: 'health-shared', date: '2026-10-07', weight: 65 })]
        resolveFetch(fetched)
        await Promise.all([p1, p2, p3])

        expect(getAllHealthData).toHaveBeenCalledTimes(1)
        expect(store.healthDataList).toEqual(fetched)
      })

      it('復元・インポート前の in-flight 取得結果が force 再取得後のストアを上書きしない', async () => {
        const { getAllHealthData } = await import('~/utils/db')
        let resolveStale!: (list: ReturnType<typeof createHealthData>[]) => void
        vi.mocked(getAllHealthData)
          .mockImplementationOnce(() => new Promise((resolve) => {
            resolveStale = resolve
          }))
          .mockResolvedValueOnce([createHealthData({ id: 'health-restored', date: '2026-10-07', weight: 61 })])

        const store = useHealthDataStore()
        const staleFetch = store.fetchHealthData()
        await store.fetchHealthData({ force: true })
        expect(store.healthDataList[0]!.id).toBe('health-restored')

        // 古い取得が後から解決しても上書きされない
        resolveStale([createHealthData({ id: 'health-stale', date: '2026-10-01', weight: 70 })])
        await staleFetch
        expect(store.healthDataList).toHaveLength(1)
        expect(store.healthDataList[0]!.id).toBe('health-restored')
        expect(store.isLoading).toBe(false)
      })
    })

    describe('Health Connect 双方向同期アクション', () => {
      it('syncDateFromHealthConnect: 部分失敗時は成功した項目のみ保存し、dirtyMetrics指定項目は保護する', async () => {
        const { getHealthDataByDate, saveHealthData } = await import('~/utils/db')
        const { readHealthConnectDailyData } = await import('~/utils/healthConnect')

        const existing = createHealthData({
          id: 'hc-1',
          date: '2025-12-15',
          weight: 66.0,
          steps: 4000,
          waterIntake: 1000,
          healthConnectSync: {
            weight: 66.0,
            steps: 4000,
            waterIntake: 1000,
          },
        })
        vi.mocked(getHealthDataByDate).mockResolvedValue(existing)
        vi.mocked(readHealthConnectDailyData).mockResolvedValue({
          date: '2025-12-15',
          steps: 9500,
          waterIntake: 1600,
          readFields: ['steps', 'waterIntake'],
          failedFields: ['weight'],
          fieldErrors: { weight: 'Read error' },
        })

        const store = useHealthDataStore()
        // waterIntake はフォームで未保存編集中として dirtyMetrics に指定
        const result = await store.syncDateFromHealthConnect('2025-12-15', {
          dirtyMetrics: ['waterIntake'],
        })

        expect(result.allFailed).toBe(false)
        expect(result.updatedFields).toEqual(['steps'])
        expect(result.skippedManualFields).toContain('waterIntake')
        expect(result.failedFields).toEqual(['weight'])
        expect(result.data?.steps).toBe(9500)
        expect(result.data?.waterIntake).toBe(1000)
        expect(result.data?.weight).toBe(66.0)
        expect(saveHealthData).toHaveBeenCalledOnce()
      })

      it('syncDateFromHealthConnect: 全項目失敗時（allFailed）は保存せずエラー状態を設定する', async () => {
        const { getHealthDataByDate, saveHealthData } = await import('~/utils/db')
        const { readHealthConnectDailyData } = await import('~/utils/healthConnect')

        vi.mocked(getHealthDataByDate).mockResolvedValue(undefined)
        vi.mocked(readHealthConnectDailyData).mockResolvedValue({
          date: '2025-12-15',
          readFields: [],
          emptyFields: [],
          failedFields: ['steps', 'sleep', 'heartRate', 'weight', 'bodyFatPercentage', 'waterIntake', 'exerciseMinutes'],
        })

        const store = useHealthDataStore()
        const result = await store.syncDateFromHealthConnect('2025-12-15')

        expect(result.allFailed).toBe(true)
        expect(store.error).toBeTruthy()
        expect(saveHealthData).not.toHaveBeenCalled()
      })

      it('writeDateToHealthConnect: 同一レコードの初回書き込み・再編集・再書き込みとバージョン更新を行う', async () => {
        const { getHealthDataByDate, saveHealthData } = await import('~/utils/db')
        const { writeHealthConnectDailyData } = await import('~/utils/healthConnect')

        const dbState: { current?: ReturnType<typeof createHealthData> } = {}
        vi.mocked(getHealthDataByDate).mockImplementation(async () => dbState.current)
        vi.mocked(saveHealthData).mockImplementation(async (saved) => {
          dbState.current = saved
        })

        const store = useHealthDataStore()

        // 1. 初回書き込み
        vi.mocked(writeHealthConnectDailyData).mockResolvedValueOnce({
          writtenFields: ['weight', 'waterIntake'],
          skippedPermissionFields: [],
          externalValues: { waterIntake: 1000 },
          tasketValues: { weight: 65.0, waterIntake: 200 },
          clientRecordVersions: { weight: 1001, waterIntake: 1001 },
        })

        const write1 = await store.writeDateToHealthConnect({
          date: '2025-12-15',
          weight: 65.0,
          waterIntake: 1200,
        })

        expect(write1.nothingToWrite).toBe(false)
        expect(write1.writtenFields).toEqual(['weight', 'waterIntake'])
        expect(write1.data.healthConnectSync?.clientRecordVersions?.weight).toBe(1001)
        expect(write1.data.healthConnectSync?.tasketValues?.waterIntake).toBe(200)

        // 2. 再編集して再書き込み（weight を 65.0 -> 64.8 に変更、waterIntake は 1200 のまま）
        vi.mocked(writeHealthConnectDailyData).mockResolvedValueOnce({
          writtenFields: ['weight'],
          skippedPermissionFields: [],
          tasketValues: { weight: 64.8 },
          clientRecordVersions: { weight: 1002 },
        })

        const write2 = await store.writeDateToHealthConnect({
          ...dbState.current,
          date: '2025-12-15',
          weight: 64.8,
          waterIntake: 1200,
        })

        expect(writeHealthConnectDailyData).toHaveBeenLastCalledWith(
          '2025-12-15',
          expect.objectContaining({
            weight: 64.8,
            clientRecordVersions: expect.objectContaining({ weight: 1001 }),
          }),
        )
        expect(write2.data.healthConnectSync?.clientRecordVersions?.weight).toBe(1002)
      })
    })

    describe('writeRangeToHealthConnect（期間一括書き込み）', () => {
      type Health = ReturnType<typeof createHealthData>

      async function setupDb(initial: Health[]) {
        const db = await import('~/utils/db')
        const hc = await import('~/utils/healthConnect')
        const rows = new Map<string, Health>(initial.map(d => [d.date, d]))
        vi.mocked(db.getHealthDataByDate).mockImplementation(async date => rows.get(date))
        vi.mocked(db.getHealthDataByDateRange).mockImplementation(async (start, end) =>
          [...rows.values()].filter(d => d.date >= start && d.date <= end).sort((a, b) => a.date.localeCompare(b.date)),
        )
        vi.mocked(db.saveHealthData).mockImplementation(async (saved) => {
          rows.set(saved.date, saved)
        })
        // 既定: 渡されたスカラー項目をすべて書き込み成功とする
        vi.mocked(hc.writeHealthConnectDailyData).mockImplementation(async (_date, payload) => {
          const fields = (['steps', 'heartRate', 'weight', 'bodyFatPercentage', 'waterIntake', 'exerciseMinutes'] as const)
            .filter(k => payload[k] !== undefined)
          return {
            writtenFields: [...fields],
            skippedPermissionFields: [],
            clientRecordVersions: Object.fromEntries(fields.map(k => [k, 1000])),
          }
        })
        return { rows, write: vi.mocked(hc.writeHealthConnectDailyData) }
      }

      const range = { startDate: '2025-12-01', endDate: '2025-12-31' }

      it('差分のある日のみ書き込み、1日ごとに進捗通知とhealthConnectSync永続化を行う', async () => {
        const synced = createHealthData({
          date: '2025-12-03',
          weight: 70,
          bodyFatPercentage: 20,
          healthConnectSync: { weight: 70, bodyFatPercentage: 20 },
        })
        const { rows, write } = await setupDb([
          createHealthData({ date: '2025-12-02', weight: 71, bodyFatPercentage: 21 }),
          synced,
          createHealthData({ date: '2025-12-04', weight: 69, bodyFatPercentage: 19 }),
        ])
        const store = useHealthDataStore()
        const progress: Array<[number, number]> = []

        const result = await store.writeRangeToHealthConnect({
          ...range,
          onProgress: p => progress.push([p.processedDays, p.totalDays]),
        })

        expect(write).toHaveBeenCalledTimes(2)
        expect(write.mock.calls.map(c => c[0])).toEqual(['2025-12-02', '2025-12-04'])
        expect(progress).toEqual([[1, 3], [2, 3], [3, 3]])
        expect(result).toMatchObject({
          totalDays: 3,
          processedDays: 3,
          writtenDays: 2,
          writtenFieldsCount: 4,
          unchangedDays: 1,
          failedDays: 0,
          cancelled: false,
          aborted: false,
          remainingDays: 0,
        })
        expect(rows.get('2025-12-02')?.healthConnectSync).toMatchObject({ weight: 71, bodyFatPercentage: 21 })
        expect(rows.get('2025-12-04')?.healthConnectSync).toMatchObject({ weight: 69, bodyFatPercentage: 19 })
        expect(store.hcOperation).toBeNull()
      })

      it('同じ期間の2回目の再実行は書き込み対象なし（冪等）', async () => {
        const { write } = await setupDb([
          createHealthData({ date: '2025-12-02', weight: 71, bodyFatPercentage: 21 }),
          createHealthData({ date: '2025-12-04', weight: 69, bodyFatPercentage: 19 }),
        ])
        const store = useHealthDataStore()

        await store.writeRangeToHealthConnect(range)
        expect(write).toHaveBeenCalledTimes(2)

        write.mockClear()
        const second = await store.writeRangeToHealthConnect(range)

        expect(write).not.toHaveBeenCalled()
        expect(second).toMatchObject({ writtenDays: 0, writtenFieldsCount: 0, unchangedDays: 2, failedDays: 0 })
      })

      it('途中キャンセル時は完了済みの日を保存して停止し、再実行で残りのみ処理する', async () => {
        const { rows, write } = await setupDb([
          createHealthData({ date: '2025-12-02', weight: 71 }),
          createHealthData({ date: '2025-12-03', weight: 72 }),
          createHealthData({ date: '2025-12-04', weight: 73 }),
        ])
        const store = useHealthDataStore()
        let processed = 0

        const first = await store.writeRangeToHealthConnect({
          ...range,
          onProgress: (p) => { processed = p.processedDays },
          shouldCancel: () => processed >= 1,
        })

        expect(first.cancelled).toBe(true)
        expect(first.processedDays).toBe(1)
        expect(first.remainingDays).toBe(2)
        expect(write).toHaveBeenCalledTimes(1)
        expect(rows.get('2025-12-02')?.healthConnectSync?.weight).toBe(71)
        expect(rows.get('2025-12-03')?.healthConnectSync).toBeUndefined()
        expect(store.hcOperation).toBeNull()

        write.mockClear()
        const second = await store.writeRangeToHealthConnect(range)

        expect(write.mock.calls.map(c => c[0])).toEqual(['2025-12-03', '2025-12-04'])
        expect(second).toMatchObject({ writtenDays: 2, unchangedDays: 1, cancelled: false })
      })

      it('項目の部分失敗は同期済みにせず、再実行で失敗項目のみ再試行する', async () => {
        const { rows, write } = await setupDb([
          createHealthData({ date: '2025-12-02', weight: 71, bodyFatPercentage: 21 }),
        ])
        write.mockResolvedValueOnce({
          writtenFields: ['weight', 'bodyFatPercentage'],
          skippedPermissionFields: [],
          failedFields: ['bodyFatPercentage'],
          fieldErrors: { bodyFatPercentage: 'boom' },
          clientRecordVersions: { weight: 1000 },
        })
        const store = useHealthDataStore()

        const first = await store.writeRangeToHealthConnect(range)

        expect(first).toMatchObject({ writtenDays: 1, writtenFieldsCount: 1, failedDays: 1, failedFieldsCount: 1 })
        expect(rows.get('2025-12-02')?.healthConnectSync?.weight).toBe(71)
        expect(rows.get('2025-12-02')?.healthConnectSync?.bodyFatPercentage).toBeUndefined()

        const second = await store.writeRangeToHealthConnect(range)

        expect(write).toHaveBeenLastCalledWith('2025-12-02', expect.objectContaining({ bodyFatPercentage: 21 }))
        expect(vi.mocked(write).mock.calls.at(-1)![1].weight).toBeUndefined()
        expect(second).toMatchObject({ writtenDays: 1, writtenFieldsCount: 1, failedDays: 0 })
      })

      it('書き込み権限不足の項目は同期済みにならず、権限付与後の再実行で書き込まれる', async () => {
        const { rows, write } = await setupDb([
          createHealthData({ date: '2025-12-02', weight: 71, bodyFatPercentage: undefined }),
        ])
        write.mockResolvedValueOnce({
          writtenFields: [],
          skippedPermissionFields: ['weight'],
          fieldErrors: { weight: 'Permission denied' },
        })
        const store = useHealthDataStore()

        const first = await store.writeRangeToHealthConnect(range)

        expect(first).toMatchObject({ writtenDays: 0, permissionSkippedFieldsCount: 1, failedDays: 0 })
        expect(rows.get('2025-12-02')?.healthConnectSync).toBeUndefined()

        const second = await store.writeRangeToHealthConnect(range)
        expect(second).toMatchObject({ writtenDays: 1, writtenFieldsCount: 1, permissionSkippedFieldsCount: 0 })
      })

      it('ローカル優先（他アプリ重複回避）の加算型項目は検証済みなら同期済みとなり再実行でスキップされる', async () => {
        const { rows, write } = await setupDb([
          createHealthData({ date: '2025-12-02', weight: undefined, bodyFatPercentage: undefined, steps: 3000 }),
        ])
        write.mockResolvedValueOnce({
          writtenFields: [],
          skippedPermissionFields: [],
          localOnlyFields: ['steps'],
          externalValues: { steps: 8000 },
          tasketValues: { steps: 0 },
        })
        const store = useHealthDataStore()

        const first = await store.writeRangeToHealthConnect(range)
        expect(first).toMatchObject({ writtenDays: 0, localOnlyFieldsCount: 1 })
        expect(rows.get('2025-12-02')?.healthConnectSync?.steps).toBe(3000)

        write.mockClear()
        const second = await store.writeRangeToHealthConnect(range)
        expect(write).not.toHaveBeenCalled()
        expect(second.unchangedDays).toBe(1)
      })

      it('1日の例外は失敗として記録して継続し、成功した日で連続エラーをリセットする', async () => {
        const { rows, write } = await setupDb([
          createHealthData({ date: '2025-12-02', weight: 71 }),
          createHealthData({ date: '2025-12-03', weight: 72 }),
        ])
        write.mockRejectedValueOnce(new Error('native failure'))
        const store = useHealthDataStore()

        const result = await store.writeRangeToHealthConnect(range)

        expect(result).toMatchObject({ processedDays: 2, writtenDays: 1, failedDays: 1, aborted: false })
        expect(rows.get('2025-12-02')?.healthConnectSync).toBeUndefined()
        expect(rows.get('2025-12-03')?.healthConnectSync?.weight).toBe(72)
      })

      it('連続して5日例外が発生した場合は中断し、残りは未処理とする', async () => {
        const days = Array.from({ length: 8 }, (_, i) =>
          createHealthData({ date: `2025-12-0${i + 1}`, weight: 70 + i }),
        )
        const { write } = await setupDb(days)
        write.mockRejectedValue(new Error('Health Connect is not available'))
        const store = useHealthDataStore()

        const result = await store.writeRangeToHealthConnect(range)

        expect(write).toHaveBeenCalledTimes(5)
        expect(result).toMatchObject({ aborted: true, processedDays: 5, failedDays: 5, remainingDays: 3 })
        expect(store.error).toBeTruthy()
        expect(store.hcOperation).toBeNull()
      })

      it('書き込み中にフォームで編集された他フィールドを同期メタデータ保存で上書きしない', async () => {
        const { rows, write } = await setupDb([
          createHealthData({ date: '2025-12-02', weight: 71, bodyFatPercentage: undefined }),
        ])
        write.mockImplementationOnce(async () => {
          // 書き込み中にユーザーが体脂肪率を保存した状況を再現
          rows.set('2025-12-02', { ...rows.get('2025-12-02')!, bodyFatPercentage: 18 })
          return { writtenFields: ['weight'], skippedPermissionFields: [], clientRecordVersions: { weight: 1000 } }
        })
        const store = useHealthDataStore()

        await store.writeRangeToHealthConnect(range)

        const saved = rows.get('2025-12-02')!
        expect(saved.bodyFatPercentage).toBe(18)
        expect(saved.healthConnectSync?.weight).toBe(71)
      })

      it('項目単位の失敗のみ（成功0件）の日が5日連続した場合も中断する', async () => {
        const days = Array.from({ length: 8 }, (_, i) =>
          createHealthData({ date: `2025-12-0${i + 1}`, weight: 70 + i, bodyFatPercentage: undefined }),
        )
        const { write } = await setupDb(days)
        write.mockResolvedValue({
          writtenFields: [],
          skippedPermissionFields: [],
          failedFields: ['weight'],
          fieldErrors: { weight: 'Write failed' },
        })
        const store = useHealthDataStore()

        const result = await store.writeRangeToHealthConnect(range)

        expect(write).toHaveBeenCalledTimes(5)
        expect(result).toMatchObject({ aborted: true, processedDays: 5, failedDays: 5, failedFieldsCount: 5, remainingDays: 3 })
      })

      it('権限不足・ローカル優先のみの日は連続エラーに数えない', async () => {
        const days = Array.from({ length: 7 }, (_, i) =>
          createHealthData({ date: `2025-12-0${i + 1}`, weight: 70 + i, bodyFatPercentage: undefined }),
        )
        const { write } = await setupDb(days)
        write.mockResolvedValue({
          writtenFields: [],
          skippedPermissionFields: ['weight'],
          fieldErrors: { weight: 'Permission denied' },
        })
        const store = useHealthDataStore()

        const result = await store.writeRangeToHealthConnect(range)

        expect(write).toHaveBeenCalledTimes(7)
        expect(result).toMatchObject({ aborted: false, processedDays: 7, permissionSkippedFieldsCount: 7 })
      })

      it('例外発生時の失敗項目数は対象項目数で集計する', async () => {
        const { write } = await setupDb([
          createHealthData({ date: '2025-12-02', weight: 71, bodyFatPercentage: 21 }),
        ])
        write.mockRejectedValueOnce(new Error('native failure'))
        const store = useHealthDataStore()

        const result = await store.writeRangeToHealthConnect(range)

        expect(result).toMatchObject({ failedDays: 1, failedFieldsCount: 2 })
      })

      it('同期メタデータに実質的な変更がない場合（未検証のローカル保存のみ）は保存しない', async () => {
        const db = await import('~/utils/db')
        const { write } = await setupDb([
          createHealthData({ date: '2025-12-02', weight: undefined, bodyFatPercentage: undefined, steps: 3000 }),
        ])
        // 読み取り権限不足などで外部値を検証できなかった localOnly
        write.mockResolvedValueOnce({
          writtenFields: [],
          skippedPermissionFields: [],
          localOnlyFields: ['steps'],
        })
        vi.mocked(db.saveHealthData).mockClear()
        const store = useHealthDataStore()

        const result = await store.writeRangeToHealthConnect(range)

        expect(result.localOnlyFieldsCount).toBe(1)
        expect(db.saveHealthData).not.toHaveBeenCalled()
      })

      it('未同期日に他アプリ由来の心拍数がある場合、hasExternalHeartRateを永続化して再実行を冪等にする', async () => {
        const { rows, write } = await setupDb([
          createHealthData({ date: '2025-12-02', weight: undefined, bodyFatPercentage: undefined, heartRate: 72 }),
        ])
        write.mockResolvedValueOnce({
          writtenFields: [],
          skippedPermissionFields: [],
          localOnlyFields: ['heartRate'],
          externalValues: { heartRate: 65 },
          hasExternalHeartRate: true,
        })
        const store = useHealthDataStore()

        const first = await store.writeRangeToHealthConnect(range)
        expect(first.localOnlyFieldsCount).toBe(1)
        expect(rows.get('2025-12-02')?.healthConnectSync).toMatchObject({ heartRate: 72, hasExternalHeartRate: true })

        write.mockClear()
        const second = await store.writeRangeToHealthConnect(range)
        expect(write).not.toHaveBeenCalled()
        expect(second.unchangedDays).toBe(1)
      })

      it('書き込み中に削除されたレコードは復活させない', async () => {
        const { rows, write } = await setupDb([
          createHealthData({ date: '2025-12-02', weight: 71, bodyFatPercentage: undefined }),
        ])
        write.mockImplementationOnce(async () => {
          rows.delete('2025-12-02')
          return { writtenFields: ['weight'], skippedPermissionFields: [], clientRecordVersions: { weight: 1000 } }
        })
        const store = useHealthDataStore()

        await store.writeRangeToHealthConnect(range)

        expect(rows.has('2025-12-02')).toBe(false)
      })

      it('期間外のデータは対象にしない', async () => {
        const { write } = await setupDb([
          createHealthData({ date: '2025-11-30', weight: 70 }),
          createHealthData({ date: '2025-12-15', weight: 71 }),
        ])
        const store = useHealthDataStore()

        const result = await store.writeRangeToHealthConnect(range)

        expect(result.totalDays).toBe(1)
        expect(write).toHaveBeenCalledTimes(1)
      })

      it('実行中は単日書き込み・単日取得・一括取得・二重の一括書き込みを拒否し、完了後にロックを解放する', async () => {
        const { write } = await setupDb([createHealthData({ date: '2025-12-02', weight: 71 })])
        let release: () => void = () => {}
        write.mockImplementationOnce(() => new Promise((resolve) => {
          release = () => resolve({ writtenFields: ['weight'], skippedPermissionFields: [] })
        }))
        const store = useHealthDataStore()

        const running = store.writeRangeToHealthConnect(range)
        await vi.waitFor(() => expect(store.hcOperation).toBe('bulkWrite'))

        await expect(store.writeRangeToHealthConnect(range)).rejects.toBeInstanceOf(HealthConnectBusyError)
        await expect(store.writeDateToHealthConnect({ date: '2025-12-02', weight: 1 })).rejects.toBeInstanceOf(HealthConnectBusyError)
        await expect(store.syncDateFromHealthConnect('2025-12-02')).rejects.toBeInstanceOf(HealthConnectBusyError)
        await expect(store.syncRecentFromHealthConnect(30)).rejects.toBeInstanceOf(HealthConnectBusyError)
        // 拒否された操作が実行中ロックを解放してしまわないこと
        expect(store.hcOperation).toBe('bulkWrite')

        release()
        await running
        expect(store.hcOperation).toBeNull()

        const hc = await import('~/utils/healthConnect')
        vi.mocked(hc.readHealthConnectDateRangeData).mockResolvedValueOnce([])
        await expect(store.syncRecentFromHealthConnect(30)).resolves.toBeDefined()
        expect(store.hcOperation).toBeNull()
      })

      it('予期しない例外（DB取得失敗）でもロックを解放する', async () => {
        const db = await import('~/utils/db')
        vi.mocked(db.getHealthDataByDateRange).mockRejectedValueOnce(new Error('db failure'))
        const store = useHealthDataStore()

        await expect(store.writeRangeToHealthConnect(range)).rejects.toThrow('db failure')
        expect(store.hcOperation).toBeNull()
      })
    })
  })
})
