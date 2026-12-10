<script setup lang="ts">
/**
 * 検索ページ
 * アイテムをキーワードや種別で検索できます。
 */
import ItemCard from '~/components/shared/ItemCard.vue'
import type { Item, ItemType } from '~/types/item'
import { categoryName, matchesCategory } from '~/utils/expenseCategories'

const router = useRouter()
const itemsStore = useItemsStore()
const categories = useExpenseCategoriesStore()
const { t } = useI18n()
const categoryFilter = ref('')
const categoryFilterId = useId()

// 検索キーワード
const searchKeyword = ref('')

// フィルタ用の種別
const selectedType = ref<ItemType | ''>('')

// 食事ログフィルタ
const mealLogFilter = ref<'all' | 'with' | 'without'>('all')

// 日付範囲フィルタ
const dateRangeStart = ref('')
const dateRangeEnd = ref('')

// 検索条件が入力されているかどうか
const hasSearchCriteria = computed(() => {
  return !!(searchKeyword.value || selectedType.value || dateRangeStart.value || dateRangeEnd.value || mealLogFilter.value !== 'all' || categoryFilter.value)
})

// 検索結果
const searchResults = computed(() => {
  // 検索条件が何もない場合は空配列を返す
  if (!hasSearchCriteria.value) {
    return []
  }

  const type = selectedType.value === '' ? undefined : selectedType.value
  let results = itemsStore.searchItems(searchKeyword.value, type)

  // 日付範囲フィルタを適用
  if (dateRangeStart.value || dateRangeEnd.value) {
    results = results.filter((item) => {
      const itemDate = new Date(item.scheduled_at)

      if (dateRangeStart.value) {
        const startDate = new Date(dateRangeStart.value)
        if (itemDate < startDate) {
          return false
        }
      }

      if (dateRangeEnd.value) {
        const endDate = new Date(dateRangeEnd.value)
        endDate.setHours(23, 59, 59, 999) // 終了日の最後まで含める
        if (itemDate > endDate) {
          return false
        }
      }

      return true
    })
  }

  // 食事ログフィルタを適用
  if (mealLogFilter.value === 'with') {
    results = results.filter(item => !!item.mealLog)
  }
  else if (mealLogFilter.value === 'without') {
    results = results.filter(item => !item.mealLog)
  }

  const filter = categoryFilter.value
  if (filter) {
    const categoryId = filter === 'unclassified' ? undefined : filter.slice('category:'.length)
    results = results.filter(item => matchesCategory(item, categoryId))
  }

  return results
})

// 検索結果の件数
const resultCount = computed(() => searchResults.value.length)

/**
 * 戻るボタン処理
 */
function goBack() {
  router.back()
}

/**
 * 種別フィルタをリセット
 */
function resetTypeFilter() {
  selectedType.value = ''
}

/**
 * 食事ログフィルタをリセット
 */
function resetMealLogFilter() {
  mealLogFilter.value = 'all'
}

/**
 * アイテムの日のページに移動
 */
function goToItemDay(item: Item) {
  const dateString = formatDate(item.scheduled_at)
  router.push(`/day/${dateString}`)
}

// マウント時にアイテムを取得
onMounted(() => {
  itemsStore.fetchItems()
})
</script>

<template>
  <div class="container">
    <!-- ヘッダー -->
    <header class="search-header">
      <button
        class="btn btn-secondary btn-icon"
        :aria-label="$t('戻る')"
        @click="goBack"
      >
        <Icon name="mdi:arrow-left" />
      </button>
      <h1>
        <Icon name="mdi:magnify" />
        {{ $t('アイテム検索') }}
      </h1>
    </header>

    <!-- 検索フォーム -->
    <section class="search-form card">
      <div class="form-group">
        <label for="search-input">
          <Icon name="mdi:magnify" />
          {{ $t('キーワード') }}
        </label>
        <UiInput
          id="search-input"
          v-model="searchKeyword"
          type="text"
          :placeholder="$t('タイトル、備考、金額で検索...')"
        />
      </div>

      <div class="form-group">
        <label>
          <Icon name="mdi:filter" />
          {{ $t('種別でフィルタ') }}
        </label>
        <div class="type-filters">
          <button
            class="filter-btn"
            :class="{ active: selectedType === '' }"
            @click="resetTypeFilter"
          >
            <Icon name="mdi:all-inclusive" />
            {{ $t('すべて') }}
          </button>
          <button
            class="filter-btn"
            :class="{ active: selectedType === 'todo' }"
            @click="selectedType = 'todo'"
          >
            <Icon name="mdi:checkbox-marked-circle-outline" />
            {{ $t('TODO') }}
          </button>
          <button
            class="filter-btn"
            :class="{ active: selectedType === 'expense' }"
            @click="selectedType = 'expense'"
          >
            <Icon name="mdi:cash-minus" />
            {{ $t('支出') }}
          </button>
          <button
            class="filter-btn"
            :class="{ active: selectedType === 'income' }"
            @click="selectedType = 'income'"
          >
            <Icon name="mdi:cash-plus" />
            {{ $t('収入') }}
          </button>
        </div>
      </div>

      <div class="form-group">
        <label :for="categoryFilterId">{{ t('支出カテゴリ') }}</label>
        <UiSelect
          :id="categoryFilterId"
          v-model="categoryFilter"
        >
          <option value="">
            {{ t('すべて') }}
          </option>
          <option value="unclassified">
            {{ t('未分類') }}
          </option>
          <option
            v-for="category in categories.categories"
            :key="category.id"
            :value="`category:${category.id}`"
          >
            {{ categoryName(category, t) }}
          </option>
        </UiSelect>
      </div>

      <div class="form-group">
        <label>
          <Icon name="mdi:food" />
          {{ $t('食事ログでフィルタ') }}
        </label>
        <div class="type-filters">
          <button
            class="filter-btn"
            :class="{ active: mealLogFilter === 'all' }"
            @click="resetMealLogFilter"
          >
            <Icon name="mdi:all-inclusive" />
            {{ $t('すべて') }}
          </button>
          <button
            class="filter-btn"
            :class="{ active: mealLogFilter === 'with' }"
            @click="mealLogFilter = 'with'"
          >
            <Icon name="mdi:food-apple" />
            {{ $t('食事ログあり') }}
          </button>
          <button
            class="filter-btn"
            :class="{ active: mealLogFilter === 'without' }"
            @click="mealLogFilter = 'without'"
          >
            <Icon name="mdi:food-off" />
            {{ $t('食事ログなし') }}
          </button>
        </div>
      </div>

      <div class="form-group">
        <label>
          <Icon name="mdi:calendar-range" />
          {{ $t('日付範囲') }}
        </label>
        <div class="date-range">
          <UiInput
            v-model="dateRangeStart"
            type="date"
            :placeholder="$t('開始日')"
          />
          <span class="date-separator">〜</span>
          <UiInput
            v-model="dateRangeEnd"
            type="date"
            :placeholder="$t('終了日')"
          />
        </div>
      </div>
    </section>

    <!-- 検索結果 -->
    <section
      v-if="hasSearchCriteria"
      class="search-results"
    >
      <div class="results-header">
        <h2>
          <Icon name="mdi:format-list-bulleted" />
          {{ $t('検索結果') }}
        </h2>
        <span class="result-count">{{ resultCount }}{{ $t('件') }}</span>
      </div>

      <div
        v-if="searchResults.length === 0"
        class="empty-state"
      >
        <Icon
          name="mdi:inbox-outline"
          class="empty-icon"
        />
        <p>{{ $t('検索条件に一致するアイテムが見つかりません') }}</p>
      </div>

      <div
        v-else
        class="results-list"
      >
        <div
          v-for="item in searchResults"
          :key="item.id"
          class="result-item"
        >
          <ItemCard
            :item="item"
            :clickable="true"
            :show-date="true"
            @click="goToItemDay(item)"
          />
        </div>
      </div>
    </section>

    <!-- 検索前の状態 -->
    <section
      v-else
      class="search-prompt"
    >
      <Icon
        name="mdi:magnify"
        class="prompt-icon"
      />
      <p>{{ $t('キーワード、種別、または日付範囲を指定して検索してください') }}</p>
    </section>
  </div>
</template>

<style lang="scss" scoped>
.search-header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;

  h1 {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 20px;
    font-weight: 600;
    flex: 1;
  }
}

.search-form {
  margin-bottom: 24px;

  .form-group {
    margin-bottom: 16px;

    &:last-child {
      margin-bottom: 0;
    }

    label {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 14px;
      font-weight: 600;
      color: #666;
      margin-bottom: 8px;

      // ダークモード対応
      .dark-mode & {
        color: #b0b0b0;
      }
    }
  }

  .type-filters {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 8px;

    @media (min-width: 500px) {
      grid-template-columns: repeat(4, 1fr);
    }
  }

  .filter-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 10px 12px;
    border: 2px solid #e0e0e0;
    border-radius: 8px;
    background-color: white;
    color: #666;
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.2s ease;

    &:hover {
      background-color: #f5f7fa;
    }

    &.active {
      background-color: #4a90d9;
      color: white;
      border-color: #4a90d9;
    }

    @media (max-width: 600px) {
      min-height: 44px;
    }
  }

  .date-range {
    display: flex;
    align-items: center;
    gap: 8px;

    .date-separator {
      color: #666;
      font-size: 14px;
      font-weight: 500;
      flex-shrink: 0;

      // ダークモード対応
      .dark-mode & {
        color: #b0b0b0;
      }
    }

    @media (max-width: 600px) {
      flex-direction: column;
      gap: 12px;

      .date-separator {
        display: none;
      }
    }
  }
}

.search-results {
  .results-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 12px;

    h2 {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 16px;
      font-weight: 600;
      color: #666;

      // ダークモード対応
      .dark-mode & {
        color: #b0b0b0;
      }
    }

    .result-count {
      font-size: 14px;
      font-weight: 600;
      color: #4a90d9;
      background-color: rgba(74, 144, 217, 0.1);
      padding: 4px 12px;
      border-radius: 12px;
    }
  }

  .empty-state {
    text-align: center;
    padding: 48px 16px;

    .empty-icon {
      font-size: 64px;
      color: #ccc;
      margin-bottom: 16px;

      // ダークモード対応
      .dark-mode & {
        color: #555;
      }
    }

    p {
      font-size: 14px;
      color: #666;
      line-height: 1.5;

      // ダークモード対応
      .dark-mode & {
        color: #b0b0b0;
      }
    }
  }

  .results-list {
    display: flex;
    flex-direction: column;
    gap: 0;

    .result-item {
      cursor: pointer;
      transition: transform 0.2s ease;

      &:hover {
        transform: translateX(4px);
      }

      &:active {
        transform: scale(0.98);
      }
    }
  }
}

.search-prompt {
  text-align: center;
  padding: 64px 16px;

  .prompt-icon {
    font-size: 80px;
    color: #ddd;
    margin-bottom: 16px;

    // ダークモード対応
    .dark-mode & {
      color: #555;
    }
  }

  p {
    font-size: 14px;
    color: #999;
    line-height: 1.6;

    // ダークモード対応
    .dark-mode & {
      color: #888;
    }
  }
}

// ダークモード対応
.dark-mode {
  .filter-btn {
    background-color: #2a2a2a;
    border-color: #444;
    color: #e0e0e0;

    &:hover {
      background-color: #333;
    }

    &.active {
      background-color: #4a90d9;
      color: white;
      border-color: #4a90d9;
    }
  }

  .result-count {
    background-color: rgba(74, 144, 217, 0.2);
  }
}
</style>
