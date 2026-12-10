import { defineStore } from 'pinia'
import type { ExpenseCategory } from '~/types/item'
import { getExpenseCategories } from '~/utils/db'

const fetchGenerations = new WeakMap<object, number>()

export const useExpenseCategoriesStore = defineStore('expenseCategories', {
  state: () => ({
    categories: [] as ExpenseCategory[],
  }),
  getters: {
    byId: state => new Map(state.categories.map(category => [category.id, category])),
  },
  actions: {
    async fetchCategories() {
      const generation = (fetchGenerations.get(this) ?? 0) + 1
      fetchGenerations.set(this, generation)
      const categories = await getExpenseCategories()
      if (generation === fetchGenerations.get(this)) this.categories = categories
    },
  },
})
