/**
 * 表記揺れ修正ツール（アイテムタイトル一括修正）の共通純粋ロジック
 * - 対象種別スコープごとのオートコンプリート候補抽出（出現回数降順・最新日時降順）
 * - 修正対象・修正後タイトルのリアルタイム件数および種別内訳カウント
 * - 入力バリデーションと支出カテゴリ混在の判定
 */
import type { Item, ItemType } from '~/types/item'
import { getItemSortTimestamp } from '~/utils/itemSchedule'

/** 一括修正の対象アイテム種別スコープ */
export type TitleRenameScope = 'all' | ItemType

/** 種別ごとの件数内訳 */
export interface TitleCountsByType {
  total: number
  todo: number
  expense: number
  income: number
}

/** IndexedDB / ストアへの一括タイトル変更オプション */
export interface BulkRenameItemTitlesOptions {
  /** 変更対象タイトル（DB 保存値と完全一致で照合） */
  sourceTitle: string
  /** 変更後タイトル（保存時に trim を適用） */
  targetTitle: string
  /** 対象アイテム種別（省略時は 'all'） */
  scope?: TitleRenameScope
  /** 確認時点で取得した対象アイテム ID 一覧（指定時は TX 内でスナップショット照合） */
  expectedIds?: string[]
}

/** 一括タイトル変更の実行結果 */
export interface BulkRenameItemTitlesResult {
  updatedCount: number
  sourceTitle: string
  targetTitle: string
  scope: TitleRenameScope
  updatedItems: Item[]
}

export type TitleNormalizationErrorCode
  = | 'INVALID_SCOPE'
    | 'EMPTY_SOURCE_TITLE'
    | 'EMPTY_TARGET_TITLE'
    | 'SAME_TITLE'
    | 'NO_MATCHING_ITEMS'
    | 'CONCURRENT_TARGETS_CHANGED'

/** 表記揺れ修正ツール専用の業務エラー（i18n キーを保持） */
export class TitleNormalizationError extends Error {
  readonly code: TitleNormalizationErrorCode
  readonly i18nKey: string

  constructor(code: TitleNormalizationErrorCode, i18nKey: string) {
    super(i18nKey)
    this.name = 'TitleNormalizationError'
    this.code = code
    this.i18nKey = i18nKey
  }
}

/** 有効な対象種別スコープか判定する */
export function isTitleRenameScope(value: unknown): value is TitleRenameScope {
  return value === 'all' || value === 'todo' || value === 'expense' || value === 'income'
}

/** 修正後タイトルを正規化する（前後空白を除去） */
export function normalizeTargetTitle(title: string): string {
  return title.trim()
}

/** アイテムが対象種別スコープに一致するか判定する */
export function matchesTitleScope(item: Pick<Item, 'type'>, scope: TitleRenameScope): boolean {
  return scope === 'all' || item.type === scope
}

/**
 * 対象スコープ内のアイテムから一意のタイトル候補を抽出する（オートコンプリート用）
 * - 末尾空白などを含む既存表記揺れも選択できるよう、保存済みのタイトル文字列を保持する
 * - 出現回数が多い順、同数の場合は最新タイムスタンプ順、さらに同値なら辞書順で整列
 */
export function getUniqueItemTitles(items: Item[], scope: TitleRenameScope = 'all'): string[] {
  const titleStats = new Map<string, { count: number, latestTimestamp: number }>()

  for (const item of items) {
    if (!matchesTitleScope(item, scope)) continue
    if (item.title.length === 0) continue

    const timestamp = getItemSortTimestamp(item)
    const existing = titleStats.get(item.title)
    if (existing) {
      existing.count += 1
      if (timestamp > existing.latestTimestamp) {
        existing.latestTimestamp = timestamp
      }
    }
    else {
      titleStats.set(item.title, { count: 1, latestTimestamp: timestamp })
    }
  }

  return Array.from(titleStats.entries())
    .sort((a, b) => {
      if (b[1].count !== a[1].count) {
        return b[1].count - a[1].count
      }
      if (b[1].latestTimestamp !== a[1].latestTimestamp) {
        return b[1].latestTimestamp - a[1].latestTimestamp
      }
      return a[0].localeCompare(b[0])
    })
    .map(entry => entry[0])
}

/**
 * 修正後タイトル用のオートコンプリート候補を整形する
 * - trim() 後の重複を除外して見た目上の重複を防ぐ
 * - 修正対象タイトルと完全一致する候補は除外する（末尾空白の除去など別文字列になる候補は残す）
 */
export function getTargetTitleSuggestions(titles: string[], sourceTitle: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []

  for (const title of titles) {
    const trimmed = normalizeTargetTitle(title)
    if (trimmed.length === 0) continue
    if (trimmed === sourceTitle) continue
    if (seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }

  return result
}

/**
 * 修正対象タイトルと種別スコープに完全一致するアイテム配列を返す
 * 支出ランキングや支出カテゴリ一括分類と整合させるため、生文字列の完全一致で照合する
 */
export function getMatchingTitleItems(
  items: Item[],
  sourceTitle: string,
  scope: TitleRenameScope = 'all',
): Item[] {
  if (sourceTitle.length === 0) return []
  return items.filter(item => matchesTitleScope(item, scope) && item.title === sourceTitle)
}

/**
 * 指定タイトル・種別スコープに完全一致するアイテム件数と種別内訳を集計する
 */
export function countItemsByTitle(
  items: Item[],
  title: string,
  scope: TitleRenameScope = 'all',
): TitleCountsByType {
  const counts: TitleCountsByType = {
    total: 0,
    todo: 0,
    expense: 0,
    income: 0,
  }
  if (title.length === 0) return counts

  for (const item of items) {
    if (!matchesTitleScope(item, scope) || item.title !== title) continue
    counts.total += 1
    counts[item.type] += 1
  }

  return counts
}

/**
 * 一括タイトル変更の入力パラメータを検証し、正規化済み入力を返す
 * 不正な入力の場合は TitleNormalizationError を送出する
 */
export function validateTitleRenameInput(
  sourceTitle: string,
  targetTitle: string,
  scope: TitleRenameScope = 'all',
): { sourceTitle: string, targetTitle: string, scope: TitleRenameScope } {
  if (!isTitleRenameScope(scope)) {
    throw new TitleNormalizationError('INVALID_SCOPE', 'アイテム種別が無効です')
  }
  if (sourceTitle.length === 0) {
    throw new TitleNormalizationError('EMPTY_SOURCE_TITLE', '修正対象のタイトルを入力してください')
  }
  const normalizedTarget = normalizeTargetTitle(targetTitle)
  if (normalizedTarget.length === 0) {
    throw new TitleNormalizationError('EMPTY_TARGET_TITLE', '修正後のタイトルを入力してください')
  }
  if (sourceTitle === normalizedTarget) {
    throw new TitleNormalizationError('SAME_TITLE', '修正対象と修正後に同じタイトルが指定されています')
  }
  return {
    sourceTitle,
    targetTitle: normalizedTarget,
    scope,
  }
}

/**
 * 統合対象と統合先に含まれる支出アイテム群について、
 * 複数カテゴリの混在または未分類・分類済みの混在があるかを判定する
 */
export function hasExpenseCategoryMismatch(
  sourceItems: Item[],
  existingTargetItems: Item[],
): boolean {
  const categoryIds = new Set<string>()
  let expenseCount = 0

  for (const item of sourceItems) {
    if (item.type !== 'expense') continue
    expenseCount += 1
    categoryIds.add(item.categoryId ?? '')
  }
  for (const item of existingTargetItems) {
    if (item.type !== 'expense') continue
    expenseCount += 1
    categoryIds.add(item.categoryId ?? '')
  }

  if (expenseCount === 0) return false
  // 2種類以上のカテゴリ（未分類 '' を含む）が混在、または全件未分類の場合に案内対象とする
  return categoryIds.size > 1 || (categoryIds.size === 1 && categoryIds.has(''))
}
