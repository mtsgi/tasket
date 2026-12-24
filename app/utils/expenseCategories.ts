import type { ExpenseCategory, ExpenseCategoryChartType, Item } from '../types/item'

const builtInCategories = [
  ['food', '食費', '#c85d23', 'mdi:food'],
  ['transport', '交通費', '#1976d2', 'mdi:train'],
  ['entertainment', '娯楽費', '#8e44ad', 'mdi:gamepad-variant-outline'],
  ['household', '日用品', '#00897b', 'mdi:basket-outline'],
  ['housing', '住居費', '#795548', 'mdi:home-outline'],
  ['communications', '通信費', '#455a64', 'mdi:wifi'],
  ['health', '医療／健康', '#c6285f', 'mdi:heart-pulse'],
  ['other', 'その他', '#64748b', 'mdi:dots-horizontal-circle-outline'],
] as const

export const defaultExpenseCategories: ExpenseCategory[] = builtInCategories.map(([id, name, color, icon], order) => ({
  id: `expense-${id}`,
  name,
  defaultName: name,
  color,
  icon,
  order,
}))

export const expenseCategoryIcons = [
  ...builtInCategories.map(([, , , icon]) => icon),
  'mdi:cart-outline', 'mdi:coffee-outline', 'mdi:tag-outline', 'mdi:gift-outline',
]

export function categoryName(category: ExpenseCategory, translate: (key: string) => string): string {
  return category.defaultName ? translate(category.defaultName) : category.name
}

export function categoryChartType(value: unknown): ExpenseCategoryChartType {
  return value === 'bar' ? 'bar' : 'doughnut'
}

export function sortCategories(categories: ExpenseCategory[]): ExpenseCategory[] {
  return [...categories].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
}

export function sameCategoryDefinition(a: ExpenseCategory, b: ExpenseCategory): boolean {
  return a.name === b.name && a.defaultName === b.defaultName && a.color === b.color && a.icon === b.icon
}

export function matchesCategory(item: Item, categoryId: string | undefined): boolean {
  return item.type === 'expense' && item.categoryId === categoryId
}

/** 完全一致する過去の支出で、最後に使用した有効なカテゴリを取得する。 */
export function latestExpenseCategory(
  items: Item[], categories: ReadonlyMap<string, ExpenseCategory>, title: string, scheduledAt: Date, excludedId?: string,
): string | undefined {
  const cutoff = scheduledAt.getTime()
  let latest: Extract<Item, { type: 'expense' }> | undefined
  for (const item of items) {
    if (item.type !== 'expense' || item.title !== title.trim() || item.id === excludedId
      || !item.categoryId || !categories.has(item.categoryId) || !(item.scheduled_at.getTime() <= cutoff)) {
      continue
    }
    if (!latest || item.scheduled_at > latest.scheduled_at
      || (item.scheduled_at.getTime() === latest.scheduled_at.getTime() && item.created_at > latest.created_at)) {
      latest = item
    }
  }
  return latest?.categoryId
}

export function groupExpenseCategories(items: Item[], categories: ReadonlyMap<string, ExpenseCategory>) {
  const groups = new Map<string | undefined, { categoryId?: string, amount: number, items: Extract<Item, { type: 'expense' }>[] }>()
  for (const item of items) {
    if (item.type !== 'expense') continue
    const categoryId = item.categoryId && categories.has(item.categoryId) ? item.categoryId : undefined
    let group = groups.get(categoryId)
    if (!group) {
      group = { categoryId, amount: 0, items: [] }
      groups.set(categoryId, group)
    }
    group.amount += item.amount
    group.items.push(item)
  }
  return [...groups.values()].sort((a, b) => b.amount - a.amount)
}

export class ExpenseCategoryError extends Error {
  constructor(public readonly i18nKey: string) {
    super(i18nKey)
  }
}
