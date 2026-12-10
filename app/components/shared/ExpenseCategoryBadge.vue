<script setup lang="ts">
import type { ExpenseCategory } from '~/types/item'
import { categoryName } from '~/utils/expenseCategories'

const props = defineProps<{ category: ExpenseCategory }>()
const { t } = useI18n()

// 設定色を背面に使い、名称とアイコンのコントラストを確保する。
const foreground = computed(() => {
  const color = props.category.color
  const channels = [color.slice(1, 3), color.slice(3, 5), color.slice(5, 7)].map((channel) => {
    const value = Number.parseInt(channel, 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  const luminance = 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
  return luminance > 0.179 ? '#000' : '#fff'
})
</script>

<template>
  <span
    class="category-badge"
    :style="{ backgroundColor: category.color, color: foreground }"
  >
    <Icon
      :name="category.icon"
      aria-hidden="true"
    />
    <span>{{ categoryName(category, t) }}</span>
  </span>
</template>

<style lang="scss" scoped>
.category-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.35em;
  vertical-align: middle;
  max-width: 100%;
  padding: 0.15em 0.5em;
  border-radius: 0.4em;
  font-size: 0.85rem;
  overflow-wrap: anywhere;

  .iconify {
    flex: none;
  }
}
</style>
