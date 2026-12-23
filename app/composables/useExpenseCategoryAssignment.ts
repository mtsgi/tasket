import type { Item, ItemType } from '~/types/item'
import { latestExpenseCategory } from '~/utils/expenseCategories'

/** 明示的な未分類（空文字）と、自動補完可能な未選択（undefined）を区別する。 */
export function useExpenseCategoryAssignment(
  title: Ref<string>, type: Ref<ItemType>, scheduledAt: ComputedRef<Date | null>, initial?: Item,
) {
  const categories = useExpenseCategoriesStore()
  const items = useItemsStore()
  const manual = ref<string>()
  const preset = ref<string>()

  const category = computed({
    get() {
      if (manual.value !== undefined) return manual.value
      if (initial?.type === 'expense' && initial.categoryId) return initial.categoryId
      if (preset.value && categories.byId.has(preset.value)) return preset.value
      if (type.value !== 'expense' || !scheduledAt.value || (initial?.type === 'expense' && initial.title === title.value.trim())) return ''
      return latestExpenseCategory(items.items, categories.byId, title.value, scheduledAt.value, initial?.id) ?? ''
    },
    set(value: string) {
      manual.value = value
    },
  })

  function changes(): { categoryId?: string } {
    if (type.value !== 'expense') return {}
    // 既存の割り当てを編集していない場合、別タブ等で移行された値を保存で戻さない。
    if (initial?.type === 'expense' && manual.value === undefined && (initial.categoryId || !category.value)) return {}
    return { categoryId: category.value || undefined }
  }

  function reset() {
    manual.value = undefined
    preset.value = undefined
  }

  return { category, preset, changes, reset }
}
