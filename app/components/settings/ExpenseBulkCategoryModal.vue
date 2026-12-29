<script setup lang="ts">
import ExpenseCategorySelect from '~/components/shared/ExpenseCategorySelect.vue'
import { bulkCategorizeExpenses, getBulkCategoryTargets } from '~/utils/expenseCategoryDb'
import { categoryName, ExpenseCategoryError } from '~/utils/expenseCategories'

const props = defineProps<{ initialTitle?: string, nested?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const settings = useSettingsStore()
const categories = useExpenseCategoriesStore()
const items = useItemsStore()

const title = ref(props.initialTitle ?? '')
const destination = ref('')
const overwrite = ref('unclassified')
const busy = ref(false)
const error = ref('')
const status = ref('')
const pending = ref<{ title: string, destination: string, overwrite: boolean, ids: string[], name: string }>()
const titleId = useId()
const modeId = useId()

const titles = computed(() => [...new Set(items.items.filter(item => item.type === 'expense').map(item => item.title))])
const target = computed(() => categories.byId.get(destination.value))
const matches = computed(() => target.value && title.value
  ? getBulkCategoryTargets(items.items, title.value, destination.value, overwrite.value === 'all')
  : [])

onMounted(() => items.fetchItems())

function review() {
  if (!target.value || !matches.value.length) return
  error.value = ''
  status.value = ''
  pending.value = {
    title: title.value,
    destination: destination.value,
    overwrite: overwrite.value === 'all',
    ids: matches.value.map(item => item.id),
    name: categoryName(target.value, t),
  }
}

async function apply() {
  const change = pending.value
  if (!change || busy.value) return
  busy.value = true
  try {
    const count = await bulkCategorizeExpenses(change.title, change.destination, change.overwrite, change.ids)
    status.value = t('{count}件の支出を分類しました', { count })
  }
  catch (cause) {
    error.value = t(cause instanceof ExpenseCategoryError ? cause.i18nKey : '支出の一括分類に失敗しました')
  }
  finally {
    pending.value = undefined
    await items.fetchItems({ force: true })
    busy.value = false
  }
}
</script>

<template>
  <UiModal
    show
    :dark="settings.darkMode"
    :nested="props.nested"
    :title="t('支出の一括分類')"
    @close="!busy && emit('close')"
  >
    <p v-if="pending">
      {{ t('「{title}」の支出{count}件を「{category}」に分類しますか？', {
        title: pending.title, count: pending.ids.length, category: pending.name,
      }) }}
    </p>
    <form
      v-else
      class="bulk-form"
      @submit.prevent="review"
    >
      <div>
        <label :for="titleId">{{ t('対象タイトル') }}</label>
        <UiAutocomplete
          :id="titleId"
          v-model="title"
          :suggestions="titles"
        />
      </div>
      <ExpenseCategorySelect
        v-model="destination"
        :label="t('分類先カテゴリ')"
        :empty-label="t('カテゴリを選択')"
      />
      <div>
        <label :for="modeId">{{ t('変更範囲') }}</label>
        <UiSelect
          :id="modeId"
          v-model="overwrite"
        >
          <option value="unclassified">
            {{ t('未分類のみ変更') }}
          </option>
          <option value="all">
            {{ t('すべて上書き') }}
          </option>
        </UiSelect>
      </div>
      <p>{{ t('変更対象 {count}件', { count: matches.length }) }}</p>
    </form>
    <p
      v-if="error"
      role="alert"
    >
      {{ error }}
    </p>
    <p
      v-if="status"
      role="status"
    >
      {{ status }}
    </p>
    <template #footer>
      <UiButton
        :disabled="busy"
        @click="pending ? pending = undefined : emit('close')"
      >
        {{ t('キャンセル') }}
      </UiButton>
      <UiButton
        v-if="pending"
        variant="primary"
        :disabled="busy"
        @click="apply"
      >
        {{ t('分類する') }}
      </UiButton>
      <UiButton
        v-else
        variant="primary"
        :disabled="busy || !matches.length"
        @click="review"
      >
        {{ t('変更内容を確認') }}
      </UiButton>
    </template>
  </UiModal>
</template>

<style lang="scss" scoped>
.bulk-form {
  display: grid;
  gap: 0.75rem;
}
</style>
