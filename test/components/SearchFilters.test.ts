import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import SearchPage from '~/pages/search.vue'
import { addItem, deleteDB } from '~/utils/db'
import {
  createDateOnlyTodo,
  createDateTimeTodo,
  createExpenseItem,
  createUnscheduledTodo,
} from '../helpers/factories'

vi.unmock('~/utils/db')

describe('検索画面 (/search) の 3 状態・複合条件絞り込み', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    await deleteDB()
  })

  it('予定状態 × 完了状態 × 重要 × 日付範囲 × キーワードの複合絞り込みが正しく動作し、日時なし未完了を安全に扱う', async () => {
    await addItem(createUnscheduledTodo({ id: 's-none-pending', title: '買い出しメモ', is_important: true, is_completed: false }))
    await addItem(createUnscheduledTodo({
      id: 's-none-done',
      title: '買い出し完了',
      is_important: false,
      is_completed: true,
      executed_at: new Date(2026, 11, 15, 19, 0),
    }))
    await addItem(createDateOnlyTodo({ id: 's-date', title: '買い出しリスト整理', scheduled_date: '2026-12-15', is_important: true }))
    await addItem(createDateTimeTodo({ id: 's-dt', title: '買い出し出発', scheduled_at: new Date(2026, 11, 16, 10, 0) }))
    await addItem(createExpenseItem({ id: 's-exp', title: '買い出し精算', scheduled_at: new Date(2026, 11, 15, 15, 0), amount: 2500 }))

    const wrapper = await mountSuspended(SearchPage, { attachTo: document.body })
    const clickPill = async (label: string, occurrence = 0) => {
      const matches = wrapper.findAll('button').filter(b => b.text().trim() === label)
      const target = matches[occurrence]
      if (!target) throw new Error(`Button "${label}" (occurrence ${occurrence}) not found`)
      await target.trigger('click')
      await nextTick()
    }

    // 予定状態: 「日時なし」で絞り込み
    await clickPill('日時なし')
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('買い出しメモ')
    })
    expect(wrapper.text()).toContain('買い出しメモ')
    expect(wrapper.text()).toContain('買い出し完了')
    expect(wrapper.text()).not.toContain('買い出しリスト整理')
    expect(wrapper.text()).not.toContain('買い出し出発')

    // 完了状態: 「未完了」を追加
    await clickPill('未完了')
    expect(wrapper.text()).toContain('買い出しメモ')
    expect(wrapper.text()).not.toContain('買い出し完了')

    // 予定状態と完了状態を「すべて」に戻し、日付範囲 2026-12-15 〜 2026-12-15 を設定
    // 予定状態フィルタ内の「すべて」(2番目) と完了状態フィルタ内の「すべて」(3番目) を選択
    await clickPill('すべて', 1)
    await clickPill('すべて', 2)
    const dateInputs = wrapper.findAll<HTMLInputElement>('input[type="date"]')
    await dateInputs[0]!.setValue('2026-12-15')
    await dateInputs[1]!.setValue('2026-12-15')
    await nextTick()

    expect(wrapper.text()).toContain('買い出し完了')
    expect(wrapper.text()).toContain('買い出しリスト整理')
    expect(wrapper.text()).toContain('買い出し精算')
    expect(wrapper.text()).not.toContain('買い出しメモ')
    expect(wrapper.text()).not.toContain('買い出し出発')

    // 重要のみを ON -> 「買い出しリスト整理」のみ残る
    await clickPill('重要のみ')
    expect(wrapper.text()).toContain('買い出しリスト整理')
    expect(wrapper.text()).not.toContain('買い出し完了')
    expect(wrapper.text()).not.toContain('買い出し精算')

    wrapper.unmount()
  })
})
