/**
 * useEffectiveToday composable のユニットテスト
 * 日付変更線跨ぎの自動更新・PWA/Android バックグラウンド復帰・dateChangeLine 設定変更時の再計算を検証する
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useSettingsStore } from '~/stores/settings'
import { useEffectiveToday } from '~/composables/useEffectiveToday'

function mountHarness() {
  let state!: ReturnType<typeof useEffectiveToday>
  const Harness = defineComponent({
    setup() {
      state = useEffectiveToday()
      return () => h('div', `${state.effectiveToday.value}|${state.effectiveTomorrow.value}`)
    },
  })
  const wrapper = mount(Harness)
  return { wrapper, state }
}

describe('useEffectiveToday', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('日付変更線（4時）を跨ぐとタイマーで effectiveToday と effectiveTomorrow が自動更新される', async () => {
    const settings = useSettingsStore()
    settings.dateChangeLine = 4
    // 2026-12-16 03:59:30 -> 実効日付は 2026-12-15
    vi.setSystemTime(new Date(2026, 11, 16, 3, 59, 30, 0))

    const { wrapper, state } = mountHarness()
    expect(state.effectiveToday.value).toBe('2026-12-15')
    expect(state.effectiveTomorrow.value).toBe('2026-12-16')

    // 31秒進めて 04:00:01 に到達
    await vi.advanceTimersByTimeAsync(31_000)
    expect(state.effectiveToday.value).toBe('2026-12-16')
    expect(state.effectiveTomorrow.value).toBe('2026-12-17')

    wrapper.unmount()
  })

  it('visibilitychange / focus / pageshow / Android resume の各復帰イベントで再計算される', async () => {
    const settings = useSettingsStore()
    settings.dateChangeLine = 0
    vi.setSystemTime(new Date(2026, 11, 15, 23, 0, 0, 0))

    const { wrapper, state } = mountHarness()
    expect(state.effectiveToday.value).toBe('2026-12-15')

    // スリープ中に日付が変わった状況を想定（タイマーを進めずシステム時刻だけ進行）
    vi.setSystemTime(new Date(2026, 11, 16, 8, 0, 0, 0))
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(state.effectiveToday.value).toBe('2026-12-16')

    vi.setSystemTime(new Date(2026, 11, 17, 8, 0, 0, 0))
    window.dispatchEvent(new Event('focus'))
    expect(state.effectiveToday.value).toBe('2026-12-17')

    vi.setSystemTime(new Date(2026, 11, 18, 8, 0, 0, 0))
    window.dispatchEvent(new Event('pageshow'))
    expect(state.effectiveToday.value).toBe('2026-12-18')

    vi.setSystemTime(new Date(2026, 11, 19, 8, 0, 0, 0))
    document.dispatchEvent(new Event('resume'))
    expect(state.effectiveToday.value).toBe('2026-12-19')

    wrapper.unmount()
  })

  it('settingsStore.dateChangeLine の変更に即座に追従して再計算する', async () => {
    const settings = useSettingsStore()
    settings.dateChangeLine = 0
    // 2026-12-16 02:30
    vi.setSystemTime(new Date(2026, 11, 16, 2, 30, 0, 0))

    const { wrapper, state } = mountHarness()
    expect(state.effectiveToday.value).toBe('2026-12-16')

    settings.dateChangeLine = 4
    await wrapper.vm.$nextTick()
    expect(state.effectiveToday.value).toBe('2026-12-15')
    expect(state.effectiveTomorrow.value).toBe('2026-12-16')

    wrapper.unmount()
  })
})
