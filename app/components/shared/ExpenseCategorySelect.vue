<script setup lang="ts">
import { categoryName } from '~/utils/expenseCategories'

defineProps<{
  label?: string
  emptyLabel?: string
  excludeId?: string
  disabled?: boolean
}>()

const value = defineModel<string>({ required: true })
const store = useExpenseCategoriesStore()
const { t } = useI18n()
const id = useId()
</script>

<template>
  <div class="category-field">
    <label :for="id">{{ label ?? t('支出カテゴリ') }}</label>
    <UiSelect
      :id="id"
      v-model="value"
      :disabled="disabled"
    >
      <option value="">
        {{ emptyLabel ?? t('未分類') }}
      </option>
      <option
        v-for="category in store.categories.filter(entry => entry.id !== excludeId)"
        :key="category.id"
        :value="category.id"
      >
        {{ categoryName(category, t) }}
      </option>
    </UiSelect>
  </div>
</template>

<style lang="scss" scoped>
.category-field {
  display: grid;
  gap: 0.35rem;
  min-width: 0;

  label {
    font-size: 0.9rem;
    font-weight: 600;
  }
}
</style>
