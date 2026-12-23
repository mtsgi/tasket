/**
 * 統計計算コンポーザブル
 * 日次・月次・年次のサマリーや支出ランキングの計算を提供します。
 */
import type { Item, DailySummary, MonthlySummary, YearlySummary, ExpenseRankingItem } from '~/types/item'
import { formatDate, getDaysInMonth, getStartOfMonth, addDays } from '~/utils/dateHelpers'
import { getItemAggregationDate } from '~/utils/itemSchedule'
import { useSettingsStore } from '~/stores/settings'

export function useStatistics() {
  /**
   * 日次サマリーを計算
   * @param items - 対象のアイテムリスト
   * @param dateString - 対象日（YYYY-MM-DD）
   * @returns 日次サマリー
   */
  function calculateDailySummary(items: Item[], dateString: string): DailySummary {
    // 収入の合計を計算
    const income = items
      .filter(item => item.type === 'income')
      .reduce((sum, item) => sum + item.amount, 0)

    // 支出の合計を計算
    const expense = items
      .filter(item => item.type === 'expense')
      .reduce((sum, item) => sum + item.amount, 0)

    // 完了・未完了タスク数をカウント
    const completedTasks = items.filter(item => item.is_completed).length
    const pendingTasks = items.filter(item => !item.is_completed).length

    return {
      date: dateString,
      income,
      expense,
      balance: income - expense,
      completedTasks,
      pendingTasks,
    }
  }

  /**
   * 月次サマリーを計算
   * @param items - 対象のアイテムリスト
   * @param yearMonth - 対象年月（YYYY-MM）
   * @returns 月次サマリー
   */
  function calculateMonthlySummary(items: Item[], yearMonth: string): MonthlySummary {
    // 収入の合計を計算
    const income = items
      .filter(item => item.type === 'income')
      .reduce((sum, item) => sum + item.amount, 0)

    // 支出の合計を計算
    const expense = items
      .filter(item => item.type === 'expense')
      .reduce((sum, item) => sum + item.amount, 0)

    // 完了・未完了タスク数をカウント
    const completedTasks = items.filter(item => item.is_completed).length
    const pendingTasks = items.filter(item => !item.is_completed).length

    return {
      yearMonth,
      income,
      expense,
      balance: income - expense,
      completedTasks,
      pendingTasks,
    }
  }

  /**
   * 年次サマリーを計算
   * @param items - 対象のアイテムリスト
   * @param year - 対象年（YYYY）
   * @returns 年次サマリー
   */
  function calculateYearlySummary(items: Item[], year: string): YearlySummary {
    // 収入の合計を計算
    const income = items
      .filter(item => item.type === 'income')
      .reduce((sum, item) => sum + item.amount, 0)

    // 支出の合計を計算
    const expense = items
      .filter(item => item.type === 'expense')
      .reduce((sum, item) => sum + item.amount, 0)

    // 完了・未完了タスク数をカウント
    const completedTasks = items.filter(item => item.is_completed).length
    const pendingTasks = items.filter(item => !item.is_completed).length

    return {
      year,
      income,
      expense,
      balance: income - expense,
      completedTasks,
      pendingTasks,
    }
  }

  /**
   * 支出ランキングを計算
   * 同じタイトルの支出をグループ化し、金額順にソート
   * @param items - 対象のアイテムリスト
   * @returns 支出ランキング（金額の多い順、0円の項目は除外）
   */
  function calculateExpenseRanking(items: Item[]): ExpenseRankingItem[] {
    // 支出アイテムのみをフィルタリング
    const expenseItems = items.filter(item => item.type === 'expense')

    // タイトルごとにグループ化
    const groupedByTitle = expenseItems.reduce((acc, item) => {
      if (!acc[item.title]) {
        acc[item.title] = { totalAmount: 0, count: 0 }
      }
      const group = acc[item.title]
      if (group) {
        group.totalAmount += item.amount
        group.count += 1
      }
      return acc
    }, {} as Record<string, { totalAmount: number, count: number }>)

    // 金額の多い順にソートして返す（0円の項目は除外）
    return Object.entries(groupedByTitle)
      .map(([title, data]) => ({
        title,
        totalAmount: data.totalAmount,
        count: data.count,
      }))
      .filter(item => item.totalAmount > 0)
      .sort((a, b) => b.totalAmount - a.totalAmount)
  }

  /**
   * 日別の収支合計を計算（グラフ表示用）
   * 日付変更線を考慮した共通集計日判定により 1 パスでグループ化
   * @param items - 対象のアイテムリスト
   * @param yearMonth - 対象年月（YYYY-MM）
   * @returns 日別の収入・支出・累計残高
   */
  function calculateDailyTotals(items: Item[], yearMonth: string): {
    dates: string[]
    incomes: number[]
    expenses: number[]
    balances: number[]
  } {
    const settingsStore = useSettingsStore()
    const dateChangeLine = settingsStore.dateChangeLine

    const startOfMonth = getStartOfMonth(yearMonth + '-01')
    const daysInMonth = getDaysInMonth(yearMonth + '-01')

    // 1 パスで日付別収支をグループ化
    const totalsByDate = new Map<string, { income: number, expense: number }>()
    for (const item of items) {
      if (item.type !== 'income' && item.type !== 'expense') continue
      const aggDate = getItemAggregationDate(item, dateChangeLine)
      if (!aggDate) continue
      let bucket = totalsByDate.get(aggDate)
      if (!bucket) {
        bucket = { income: 0, expense: 0 }
        totalsByDate.set(aggDate, bucket)
      }
      if (item.type === 'income') bucket.income += item.amount
      else bucket.expense += item.amount
    }

    const dates: string[] = []
    const incomes: number[] = []
    const expenses: number[] = []
    const balances: number[] = []

    let cumulativeBalance = 0 // 累計残高

    // 月の各日について計算
    for (let i = 0; i < daysInMonth; i++) {
      const currentDate = addDays(startOfMonth, i)
      const dateString = formatDate(currentDate)
      dates.push(String(i + 1)) // グラフのラベル用（日にちのみ）

      const bucket = totalsByDate.get(dateString)
      const dayIncome = bucket?.income ?? 0
      const dayExpense = bucket?.expense ?? 0

      cumulativeBalance += dayIncome - dayExpense

      incomes.push(dayIncome)
      expenses.push(dayExpense)
      balances.push(cumulativeBalance)
    }

    return { dates, incomes, expenses, balances }
  }

  /**
   * 特定の日のアイテム数と金額を取得（カレンダー表示用）
   * 日付変更線を考慮した共通集計日判定でフィルタリング（日時なし未完了は除外、日時なし完了・日付のみは反映）
   * @param items - 対象のアイテムリスト
   * @param dateString - 対象日（YYYY-MM-DD）
   * @returns アイテム数と収支
   */
  function getItemCountByDate(items: Item[], dateString: string): {
    total: number
    completed: number
    income: number
    expense: number
  } {
    const settingsStore = useSettingsStore()
    const dateChangeLine = settingsStore.dateChangeLine

    let total = 0
    let completed = 0
    let income = 0
    let expense = 0

    for (const item of items) {
      if (getItemAggregationDate(item, dateChangeLine) !== dateString) continue
      total += 1
      if (item.is_completed) completed += 1
      if (item.type === 'income') income += item.amount
      else if (item.type === 'expense') expense += item.amount
    }

    return { total, completed, income, expense }
  }

  return {
    calculateDailySummary,
    calculateMonthlySummary,
    calculateYearlySummary,
    calculateExpenseRanking,
    calculateDailyTotals,
    getItemCountByDate,
  }
}
