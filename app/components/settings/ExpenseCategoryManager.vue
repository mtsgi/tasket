<script setup lang="ts">
import { v4 as uuidv4 } from 'uuid'
import type { ExpenseCategory } from '~/types/item'
import type { CategoryReferences } from '~/utils/expenseCategoryDb'
import { deleteExpenseCategory, getCategoryReferences, moveExpenseCategory, saveExpenseCategory } from '~/utils/expenseCategoryDb'
import { categoryName, defaultExpenseCategories, expenseCategoryIcons, ExpenseCategoryError } from '~/utils/expenseCategories'
import ExpenseCategoryBadge from '~/components/shared/ExpenseCategoryBadge.vue'
import ExpenseCategorySelect from '~/components/shared/ExpenseCategorySelect.vue'
import ExpenseBulkCategoryModal from './ExpenseBulkCategoryModal.vue'

const { t } = useI18n()
const store = useExpenseCategoriesStore()
const settings = useSettingsStore()
const items = useItemsStore()
const presets = usePresetsStore()

const editing = ref<ExpenseCategory | null>()
const deleting = ref<{ category: ExpenseCategory, references: CategoryReferences }>()
const showBulk = ref(false)
const name = ref('')
const color = ref('#1976d2')
const icon = ref('mdi:tag-outline')
const destination = ref('')
const busy = ref(false)
const error = ref('')

function report(cause: unknown) {
  error.value = t(cause instanceof ExpenseCategoryError ? cause.i18nKey : '支出カテゴリの変更に失敗しました')
}

function openEditor(category: ExpenseCategory | null) {
  error.value = ''
  editing.value = category
  name.value = category ? categoryName(category, t) : ''
  color.value = category?.color ?? defaultExpenseCategories[1]!.color
  icon.value = category?.icon ?? 'mdi:tag-outline'
}

async function save() {
  if (!name.value.trim() || busy.value) return
  const category = editing.value
  const keepDefaultName = category?.defaultName && name.value.trim() === categoryName(category, t)
  busy.value = true
  error.value = ''
  try {
    await saveExpenseCategory(category?.id ?? uuidv4(), {
      name: keepDefaultName ? category.name : name.value.trim(),
      defaultName: keepDefaultName ? category.defaultName : undefined,
      color: color.value,
      icon: icon.value,
    }, !category)
    await store.fetchCategories()
    editing.value = undefined
  }
  catch (cause) {
    report(cause)
  }
  finally {
    busy.value = false
  }
}

async function move(id: string, offset: -1 | 1) {
  busy.value = true
  error.value = ''
  try {
    await moveExpenseCategory(id, offset)
    await store.fetchCategories()
  }
  catch (cause) {
    report(cause)
  }
  finally {
    busy.value = false
  }
}

async function confirmDeletion(category: ExpenseCategory) {
  error.value = ''
  destination.value = ''
  try {
    deleting.value = { category, references: await getCategoryReferences(category.id) }
  }
  catch (cause) {
    report(cause)
  }
}

async function remove() {
  const change = deleting.value
  if (!change || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await deleteExpenseCategory(change.category.id, destination.value || undefined, change.references)
    await Promise.all([store.fetchCategories(), items.fetchItems({ force: true }), presets.fetchPresets()])
    deleting.value = undefined
  }
  catch (cause) {
    report(cause)
    try {
      deleting.value = { ...change, references: await getCategoryReferences(change.category.id) }
      await store.fetchCategories()
    }
    catch (refreshError) {
      report(refreshError)
    }
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <h2>
    <Icon name="mdi:tag-outline" />
    {{ t('支出カテゴリ') }}
  </h2>
  <ul class="category-list">
    <li
      v-for="(category, index) in store.categories"
      :key="category.id"
    >
      <ExpenseCategoryBadge :category="category" />
      <div class="category-actions">
        <UiButton
          icon
          :aria-label="t('上へ移動')"
          :disabled="busy || index === 0"
          @click="move(category.id, -1)"
        >
          <Icon name="mdi:chevron-up" />
        </UiButton>
        <UiButton
          icon
          :aria-label="t('下へ移動')"
          :disabled="busy || index === store.categories.length - 1"
          @click="move(category.id, 1)"
        >
          <Icon name="mdi:chevron-down" />
        </UiButton>
        <UiButton
          icon
          :aria-label="t('編集')"
          :disabled="busy"
          @click="openEditor(category)"
        >
          <Icon name="mdi:pencil" />
        </UiButton>
        <UiButton
          icon
          :aria-label="t('削除')"
          :disabled="busy"
          @click="confirmDeletion(category)"
        >
          <Icon name="mdi:delete-outline" />
        </UiButton>
      </div>
    </li>
  </ul>
  <div class="category-actions">
    <UiButton
      variant="primary"
      @click="openEditor(null)"
    >
      <Icon name="mdi:plus" />
      {{ t('カテゴリを追加') }}
    </UiButton>
    <UiButton @click="showBulk = true">
      {{ t('支出の一括分類') }}
    </UiButton>
  </div>
  <p
    v-if="error && editing === undefined && !deleting"
    role="alert"
  >
    {{ error }}
  </p>

  <UiModal
    :show="editing !== undefined"
    :title="t(editing ? 'カテゴリを編集' : 'カテゴリを追加')"
    :dark="settings.darkMode"
    @close="!busy && (editing = undefined)"
  >
    <form
      id="expense-category-editor"
      class="category-editor"
      @submit.prevent="save"
    >
      <label for="expense-category-name">{{ t('カテゴリ名') }}</label>
      <UiInput
        id="expense-category-name"
        v-model="name"
        required
      />
      <label for="expense-category-color">{{ t('色') }}</label>
      <input
        id="expense-category-color"
        v-model="color"
        type="color"
      >
      <label>{{ t('アイコン') }}</label>
      <div class="icon-options">
        <UiButton
          v-for="option in expenseCategoryIcons"
          :key="option"
          icon
          :variant="icon === option ? 'primary' : 'secondary'"
          :aria-label="t('アイコンを選択', { name: option.replace('mdi:', '') })"
          :aria-pressed="icon === option"
          @click="icon = option"
        >
          <Icon :name="option" />
        </UiButton>
      </div>
      <p
        v-if="error"
        role="alert"
      >
        {{ error }}
      </p>
    </form>
    <template #footer>
      <UiButton
        :disabled="busy"
        @click="editing = undefined"
      >
        {{ t('キャンセル') }}
      </UiButton>
      <UiButton
        variant="primary"
        type="submit"
        form="expense-category-editor"
        :disabled="busy || !name.trim()"
      >
        {{ t('保存') }}
      </UiButton>
    </template>
  </UiModal>

  <UiModal
    v-if="deleting"
    show
    :title="t('カテゴリを削除')"
    :dark="settings.darkMode"
    @close="!busy && (deleting = undefined)"
  >
    <div class="category-editor">
      <ExpenseCategoryBadge :category="deleting.category" />
      <p>
        {{ t('支出 {items}件、プリセット {presets}件に使用されています', {
          items: deleting.references.itemIds.length, presets: deleting.references.presetIds.length,
        }) }}
      </p>
      <ExpenseCategorySelect
        v-if="deleting.references.itemIds.length || deleting.references.presetIds.length"
        v-model="destination"
        :exclude-id="deleting.category.id"
        :label="t('移行先カテゴリ')"
        :empty-label="t('未分類に戻す')"
      />
      <p
        v-if="error"
        role="alert"
      >
        {{ error }}
      </p>
    </div>
    <template #footer>
      <UiButton
        :disabled="busy"
        @click="deleting = undefined"
      >
        {{ t('キャンセル') }}
      </UiButton>
      <UiButton
        variant="danger"
        :disabled="busy"
        @click="remove"
      >
        {{ t('削除') }}
      </UiButton>
    </template>
  </UiModal>

  <ExpenseBulkCategoryModal
    v-if="showBulk"
    @close="showBulk = false"
  />
</template>

<style lang="scss" scoped>
.category-list {
  list-style: none;
  padding: 0;

  li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 0.5rem;
    padding-block: 0.4rem;
  }
}

.category-actions, .icon-options {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;

  button {
    min-height: 44px;
    min-width: 44px;
  }
}

.category-editor {
  display: grid;
  gap: 0.6rem;
  justify-items: start;

  input[type='color'] {
    min-height: 44px;
    min-width: 60px;
  }
}
</style>
