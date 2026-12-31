/**
 * HealthConnectBulkWriteModal コンポーネントのユニットテスト
 * - 一括書き込み成功後の lastSyncedAt 更新
 * - 画面離脱（アンマウント）時に実行中の書き込みを中止し、ロックを解放すること
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import HealthConnectBulkWriteModal from '~/components/settings/HealthConnectBulkWriteModal.vue'
import { useHealthDataStore } from '~/stores/healthData'
import { useSettingsStore } from '~/stores/settings'
import { createHealthData } from '../helpers/factories'
import { createEmptyPermissionsMap, writeHealthConnectDailyData, type HealthConnectPermissionsMap } from '~/utils/healthConnect'
import { getAllHealthData, getHealthDataByDate, getHealthDataByDateRange, saveHealthData } from '~/utils/db'

vi.mock('~/utils/healthConnect', async () => {
  const actual = await vi.importActual<typeof import('~/utils/healthConnect')>('~/utils/healthConnect')
  return {
    ...actual,
    getHealthConnectPermissions: vi.fn(),
    writeHealthConnectDailyData: vi.fn(),
  }
})

function allGrantedPermissions(): HealthConnectPermissionsMap {
  const map = createEmptyPermissionsMap()
  for (const key of Object.keys(map) as Array<keyof HealthConnectPermissionsMap>) {
    map[key] = { read: true, write: true }
  }
  return map
}

describe('HealthConnectBulkWriteModal.vue', () => {
  const today = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const dateOf = (offset: number) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }

  let rows: Map<string, ReturnType<typeof createHealthData>>

  beforeEach(async () => {
    vi.clearAllMocks()
    rows = new Map([1, 2, 3].map(offset => [
      dateOf(offset),
      createHealthData({ date: dateOf(offset), weight: 70 + offset, bodyFatPercentage: undefined }),
    ]))
    vi.mocked(getAllHealthData).mockImplementation(async () => [...rows.values()])
    vi.mocked(getHealthDataByDate).mockImplementation(async date => rows.get(date))
    vi.mocked(getHealthDataByDateRange).mockImplementation(async (start, end) =>
      [...rows.values()].filter(d => d.date >= start && d.date <= end),
    )
    vi.mocked(saveHealthData).mockImplementation(async (saved) => {
      rows.set(saved.date, saved)
    })
    const hc = await import('~/utils/healthConnect')
    vi.mocked(hc.getHealthConnectPermissions).mockResolvedValue({
      permissions: allGrantedPermissions(),
      allGranted: true,
      anyReadGranted: true,
      anyWriteGranted: true,
    })
  })

  function findButton(label: string): HTMLButtonElement | undefined {
    return [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes(label)) as HTMLButtonElement | undefined
  }

  it('書き込み成功後に lastSyncedAt を更新し、結果サマリーを表示する', async () => {
    vi.mocked(writeHealthConnectDailyData).mockResolvedValue({
      writtenFields: ['weight'],
      skippedPermissionFields: [],
      clientRecordVersions: { weight: 1000 },
    })
    const settingsStore = useSettingsStore()
    settingsStore.healthConnectSettings = { enabled: true, lastSyncedAt: null }

    const wrapper = await mountSuspended(HealthConnectBulkWriteModal, {
      props: { show: true, permissions: allGrantedPermissions() },
    })
    await vi.waitFor(() => expect(findButton('書き込みを開始')?.disabled).toBe(false))

    findButton('書き込みを開始')!.click()
    await vi.waitFor(() => expect(document.body.textContent).toContain('一括書き込みが完了しました'))

    expect(writeHealthConnectDailyData).toHaveBeenCalledTimes(3)
    expect(settingsStore.healthConnectSettings.lastSyncedAt).toBeTruthy()
    expect(useHealthDataStore().hcOperation).toBeNull()
    wrapper.unmount()
  })

  it('書き込みが1日も成功しなかった場合は lastSyncedAt を更新しない', async () => {
    vi.mocked(writeHealthConnectDailyData).mockResolvedValue({
      writtenFields: [],
      skippedPermissionFields: ['weight'],
    })
    const settingsStore = useSettingsStore()
    settingsStore.healthConnectSettings = { enabled: true, lastSyncedAt: null }

    const wrapper = await mountSuspended(HealthConnectBulkWriteModal, {
      props: { show: true, permissions: allGrantedPermissions() },
    })
    await vi.waitFor(() => expect(findButton('書き込みを開始')?.disabled).toBe(false))

    findButton('書き込みを開始')!.click()
    await vi.waitFor(() => expect(document.body.textContent).toContain('一括書き込みが完了しました'))

    expect(settingsStore.healthConnectSettings.lastSyncedAt).toBeNull()
    wrapper.unmount()
  })

  it('実行中にアンマウント（画面離脱）されると中止を要求し、現在の1日分の完了後に停止してロックを解放する', async () => {
    let release: (() => void) | undefined
    vi.mocked(writeHealthConnectDailyData).mockReset()
    vi.mocked(writeHealthConnectDailyData).mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ writtenFields: ['weight'], skippedPermissionFields: [] })
    }))
    vi.mocked(writeHealthConnectDailyData).mockResolvedValue({ writtenFields: ['weight'], skippedPermissionFields: [] })
    const healthStore = useHealthDataStore()

    const wrapper = await mountSuspended(HealthConnectBulkWriteModal, {
      props: { show: true, permissions: allGrantedPermissions() },
    })
    await vi.waitFor(() => expect(findButton('書き込みを開始')?.disabled).toBe(false))

    findButton('書き込みを開始')!.click()
    await vi.waitFor(() => expect(healthStore.hcOperation).toBe('bulkWrite'))

    // 書き込み呼び出し（1日目）が保留状態になるまで待ってからアンマウントする
    await vi.waitFor(() => expect(release).toBeDefined())

    wrapper.unmount()
    release!()
    await vi.waitFor(() => expect(healthStore.hcOperation).toBeNull())
    await flushPromises()

    // 1日目の完了後に停止し、残り2日は処理されない
    expect(writeHealthConnectDailyData).toHaveBeenCalledTimes(1)
  })
})
