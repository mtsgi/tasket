import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import MenuPage from '~/pages/menu.vue'
import { addItem, deleteDB, getAllItems } from '~/utils/db'
import { createExpenseItem } from '../helpers/factories'

vi.unmock('~/utils/db')

describe('ローカルインポートのイベントループ経由キャンセル', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    await deleteDB()
  })

  it('同期 JSON.parse / prepareBackupData 完了後に UI キャンセルが実行された場合、既存 DB を変更せず中断する', async () => {
    const existing = createExpenseItem({ id: 'local-existing', categoryId: 'expense-food' })
    await addItem(existing)

    // 確認ダイアログは続行を返す想定にし、それでもキャンセルが優先されることを検証する
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))

    const wrapper = await mountSuspended(MenuPage, {
      attachTo: document.body,
    })
    await nextTick()

    const incomingPayload = JSON.stringify({
      version: 10,
      exportedAt: '2026-12-22T00:00:00.000Z',
      items: [{
        id: 'imported-should-not-write',
        title: '取り込まれてはいけないアイテム',
        type: 'todo',
        amount: 0,
        is_completed: false,
        is_important: false,
        scheduled_at: '2026-12-22T08:00:00.000Z',
        executed_at: null,
        created_at: '2026-12-22T08:00:00.000Z',
        notes: '',
      }],
    })
    const file = new File([incomingPayload], 'backup.json', { type: 'application/json' })

    // 同期 JSON.parse 実行中に UI キャンセルボタン押下（マクロタスク）が積まれる状況を再現
    const origParse = JSON.parse
    vi.spyOn(JSON, 'parse').mockImplementationOnce((text) => {
      const parsed = origParse(text)
      setTimeout(() => {
        const cancelBtn = wrapper.findAll('button').find(b => b.text().includes('キャンセル'))
        cancelBtn?.trigger('click')
      }, 0)
      return parsed
    })

    const fileInput = wrapper.find<HTMLInputElement>('input[type="file"]')
    expect(fileInput.exists()).toBe(true)
    Object.defineProperty(fileInput.element, 'files', {
      value: [file],
      configurable: true,
    })
    await fileInput.trigger('change')

    // 非同期インポート処理と yieldToEventLoop が完了するまで待機
    await vi.waitFor(() => {
      const notif = document.body.querySelector('.notification') || wrapper.find('.notification').element
      expect(notif?.textContent).toContain('処理がキャンセルされました')
    }, { timeout: 3000 })

    // DB が一切書き換えられていないことを検証
    const items = await getAllItems()
    expect(items).toEqual([existing])

    wrapper.unmount()
  })
})
