/**
 * 表記揺れ修正ツール（app/utils/titleNormalization.ts）の純粋関数ユニットテスト
 */
import { describe, expect, it } from 'vitest'
import {
  countItemsByTitle,
  getMatchingTitleItems,
  getTargetTitleSuggestions,
  getUniqueItemTitles,
  hasExpenseCategoryMismatch,
  isTitleRenameScope,
  normalizeTargetTitle,
  TitleNormalizationError,
  validateTitleRenameInput,
} from '~/utils/titleNormalization'
import {
  createDateOnlyTodo,
  createExpenseItem,
  createIncomeItem,
  createItem,
  createUnscheduledTodo,
} from '../helpers/factories'

describe('titleNormalization ユーティリティ', () => {
  describe('isTitleRenameScope / normalizeTargetTitle', () => {
    it('有効な対象種別スコープのみ true を返す', () => {
      expect(isTitleRenameScope('all')).toBe(true)
      expect(isTitleRenameScope('todo')).toBe(true)
      expect(isTitleRenameScope('expense')).toBe(true)
      expect(isTitleRenameScope('income')).toBe(true)
      expect(isTitleRenameScope('invalid')).toBe(false)
      expect(isTitleRenameScope(undefined)).toBe(false)
    })

    it('修正後タイトルの前後空白を除去する', () => {
      expect(normalizeTargetTitle('  コーヒー  ')).toBe('コーヒー')
      expect(normalizeTargetTitle('   ')).toBe('')
    })
  })

  describe('getUniqueItemTitles', () => {
    it('対象スコープ内のタイトルを出現回数降順・最新日時降順で一意抽出する', () => {
      const items = [
        createExpenseItem({ id: 'e1', title: 'コンビニ', scheduled_at: new Date('2026-12-01T10:00:00') }),
        createExpenseItem({ id: 'e2', title: 'コンビニ', scheduled_at: new Date('2026-12-05T10:00:00') }),
        createExpenseItem({ id: 'e3', title: 'スーパー', scheduled_at: new Date('2026-12-10T10:00:00') }),
        createExpenseItem({ id: 'e4', title: 'カフェ', scheduled_at: new Date('2026-12-03T10:00:00') }),
        createUnscheduledTodo({ id: 't1', title: 'スーパー', created_at: new Date('2026-12-12T08:00:00') }),
        createIncomeItem({ id: 'i1', title: '給料', scheduled_at: new Date('2026-12-25T09:00:00') }),
        createExpenseItem({ id: 'e5', title: 'コーヒー ', scheduled_at: new Date('2026-12-02T10:00:00') }),
        createItem({ id: 'empty', title: '' }),
      ]

      // all: スーパー(2件, 最新12/12) > コンビニ(2件, 最新12/05) > 給料(1件, 12/25) > カフェ(1件, 12/03) > "コーヒー "(1件, 12/02)
      expect(getUniqueItemTitles(items, 'all')).toEqual([
        'スーパー',
        'コンビニ',
        '給料',
        'カフェ',
        'コーヒー ',
      ])

      // expense のみ
      expect(getUniqueItemTitles(items, 'expense')).toEqual([
        'コンビニ',
        'スーパー',
        'カフェ',
        'コーヒー ',
      ])

      // todo のみ
      expect(getUniqueItemTitles(items, 'todo')).toEqual(['スーパー'])

      // income のみ
      expect(getUniqueItemTitles(items, 'income')).toEqual(['給料'])
    })
  })

  describe('getTargetTitleSuggestions', () => {
    it('trim 後の重複と sourceTitle と完全一致する候補を除外し、末尾空白除去後の候補は残す', () => {
      const titles = ['コーヒー', 'コーヒー ', '  コーヒー', 'こーひー', '   ', 'カフェ']

      expect(getTargetTitleSuggestions(titles, 'こーひー')).toEqual(['コーヒー', 'カフェ'])
      expect(getTargetTitleSuggestions(titles, 'コーヒー')).toEqual(['こーひー', 'カフェ'])
      // 末尾空白付きタイトルを修正対象に選んだ場合は、正規化後の「コーヒー」を候補に残す
      expect(getTargetTitleSuggestions(titles, 'コーヒー ')).toEqual(['コーヒー', 'こーひー', 'カフェ'])
    })
  })

  describe('getMatchingTitleItems / countItemsByTitle', () => {
    it('生文字列の完全一致かつ対象スコープでアイテム抽出と種別内訳カウントを行う', () => {
      const items = [
        createUnscheduledTodo({ id: 't-none', title: 'コーヒー' }),
        createDateOnlyTodo({ id: 't-date', title: 'コーヒー', scheduled_date: '2026-12-15' }),
        createExpenseItem({ id: 'e-1', title: 'コーヒー', amount: 450 }),
        createExpenseItem({ id: 'e-space', title: 'コーヒー ', amount: 450 }),
        createIncomeItem({ id: 'i-1', title: 'コーヒー', amount: 1000 }),
      ]

      expect(getMatchingTitleItems(items, 'コーヒー', 'all').map(i => i.id)).toEqual([
        't-none',
        't-date',
        'e-1',
        'i-1',
      ])
      expect(getMatchingTitleItems(items, 'コーヒー ', 'expense').map(i => i.id)).toEqual(['e-space'])
      expect(getMatchingTitleItems(items, '', 'all')).toEqual([])

      expect(countItemsByTitle(items, 'コーヒー', 'all')).toEqual({
        total: 4,
        todo: 2,
        expense: 1,
        income: 1,
      })
      expect(countItemsByTitle(items, 'コーヒー', 'expense')).toEqual({
        total: 1,
        todo: 0,
        expense: 1,
        income: 0,
      })
      expect(countItemsByTitle(items, '', 'all')).toEqual({
        total: 0,
        todo: 0,
        expense: 0,
        income: 0,
      })
    })
  })

  describe('validateTitleRenameInput', () => {
    it('正常な入力は修正後タイトルを trim して返す（末尾空白の修正を許可）', () => {
      expect(validateTitleRenameInput('コーヒー ', '  コーヒー  ', 'expense')).toEqual({
        sourceTitle: 'コーヒー ',
        targetTitle: 'コーヒー',
        scope: 'expense',
      })
    })

    it('空の修正対象・空白のみの修正後・同一タイトル・不正スコープをエラーにする', () => {
      expect(() => validateTitleRenameInput('', 'コーヒー', 'all')).toThrow(TitleNormalizationError)
      expect(() => validateTitleRenameInput('こーひー', '   ', 'all')).toThrow(TitleNormalizationError)
      expect(() => validateTitleRenameInput('コーヒー', '  コーヒー  ', 'all')).toThrow(TitleNormalizationError)
      expect(() => validateTitleRenameInput('こーひー', 'コーヒー', 'unknown' as never)).toThrow(TitleNormalizationError)
    })
  })

  describe('hasExpenseCategoryMismatch', () => {
    it('支出がない場合・全支出が同一カテゴリの場合は false、混在または全件未分類の場合は true を返す', () => {
      const todo = createUnscheduledTodo({ id: 't1', title: '買い出し' })
      const expFood1 = createExpenseItem({ id: 'e1', title: 'スタバ', categoryId: 'expense-food' })
      const expFood2 = createExpenseItem({ id: 'e2', title: 'スターバックス', categoryId: 'expense-food' })
      const expOther = createExpenseItem({ id: 'e3', title: 'スタバ', categoryId: 'expense-other' })
      const expUncategorized = createExpenseItem({ id: 'e4', title: 'スタバ' })

      expect(hasExpenseCategoryMismatch([todo], [])).toBe(false)
      expect(hasExpenseCategoryMismatch([expFood1], [expFood2])).toBe(false)
      expect(hasExpenseCategoryMismatch([expFood1], [expOther])).toBe(true)
      expect(hasExpenseCategoryMismatch([expUncategorized], [expFood2])).toBe(true)
      expect(hasExpenseCategoryMismatch([expUncategorized], [])).toBe(true)
    })
  })
})
