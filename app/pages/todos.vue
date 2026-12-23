<script setup lang="ts">
/**
 * TODO 専用一覧画面
 * 全 TODO（日時なし・日付のみ・日時指定）を横断的に管理します。
 * - 初期フィルター: 日時なし / 初期表示: 未完了のみ
 * - フィルター: 日時なし・今日・予定あり・過去の未完了・すべて
 * - 日付変更線越えおよび PWA / Android バックグラウンド復帰時に自動更新
 */
import type { Item } from '~/types/item'
import { useItemsStore } from '~/stores/items'
import { useSettingsStore } from '~/stores/settings'
import { useCloudBackupStore } from '~/stores/cloudBackup'
import { useEffectiveToday } from '~/composables/useEffectiveToday'
import { isBackupOperationActive } from '~/utils/backupLock'
import {
  compareTodosForList,
  getItemAggregationDate,
  isOverdueTodo,
  type TodoSortKey,
} from '~/utils/itemSchedule'
import ItemCard from '~/components/shared/ItemCard.vue'
import ItemForm from '~/components/DailyView/ItemForm.vue'

type TodoFilter = 'unscheduled' | 'today' | 'scheduled' | 'overdue' | 'all'

const router = useRouter()
const { locale } = useI18n()
const itemsStore = useItemsStore()
const settingsStore = useSettingsStore()
const cloudBackupStore = useCloudBackupStore()

const { effectiveToday } = useEffectiveToday({
  onRefresh: () => {
    if (!cloudBackupStore.isOperating && !isBackupOperationActive()) {
      void itemsStore.fetchItems({ force: true })
    }
  },
})

// フィルター・検索・並べ替え状態
const activeFilter = ref<TodoFilter>('unscheduled')
const showCompleted = ref(false)
const importantOnly = ref(false)
const keyword = ref('')
const sortKey = ref<TodoSortKey>('created_desc')
const showCreateForm = ref(false)

// 過去の未完了は常に未完了のみ表示
const isCompletedToggleDisabled = computed(() => activeFilter.value === 'overdue')
const effectiveShowCompleted = computed(() =>
  activeFilter.value === 'overdue' ? false : showCompleted.value,
)

const allTodos = computed(() => itemsStore.allTodos)

function matchesFilter(item: Item, filter: TodoFilter, includeCompleted: boolean): boolean {
  const dateChangeLine = settingsStore.dateChangeLine
  const todayStr = effectiveToday.value

  if (filter === 'overdue') {
    return isOverdueTodo(item, todayStr, dateChangeLine)
  }

  if (!includeCompleted && item.is_completed) {
    return false
  }

  switch (filter) {
    case 'unscheduled':
      return item.schedule_mode === 'none'
    case 'today': {
      // 当日の予定（date / datetime）および完了済み表示 ON 時は当日完了の日時なし TODO
      const aggDate = getItemAggregationDate(item, dateChangeLine)
      return aggDate === todayStr
    }
    case 'scheduled':
      return item.schedule_mode === 'date' || item.schedule_mode === 'datetime'
    case 'all':
      return true
  }
}

const filterCounts = computed<Record<TodoFilter, number>>(() => {
  const includeCompleted = showCompleted.value
  let unscheduled = 0
  let today = 0
  let scheduled = 0
  let overdue = 0
  let all = 0

  for (const item of allTodos.value) {
    if (matchesFilter(item, 'unscheduled', includeCompleted)) unscheduled += 1
    if (matchesFilter(item, 'today', includeCompleted)) today += 1
    if (matchesFilter(item, 'scheduled', includeCompleted)) scheduled += 1
    if (matchesFilter(item, 'overdue', false)) overdue += 1
    if (matchesFilter(item, 'all', includeCompleted)) all += 1
  }

  return { unscheduled, today, scheduled, overdue, all }
})

const filteredTodos = computed<Item[]>(() => {
  const lowerKeyword = keyword.value.toLowerCase().trim()
  const includeCompleted = effectiveShowCompleted.value
  const currentLocale = locale.value === 'en' ? 'en' : 'ja'

  return allTodos.value
    .filter((item) => {
      if (!matchesFilter(item, activeFilter.value, includeCompleted)) return false
      if (importantOnly.value && !item.is_important) return false
      if (lowerKeyword) {
        const titleMatch = item.title.toLowerCase().includes(lowerKeyword)
        const notesMatch = item.notes.toLowerCase().includes(lowerKeyword)
        if (!titleMatch && !notesMatch) return false
      }
      return true
    })
    .slice()
    .sort((a, b) => compareTodosForList(a, b, sortKey.value, settingsStore.dateChangeLine, currentLocale))
})

function hasNavigableDay(item: Item): boolean {
  return getItemAggregationDate(item, settingsStore.dateChangeLine) !== null
}

function handleCardClick(item: Item) {
  const aggDate = getItemAggregationDate(item, settingsStore.dateChangeLine)
  if (aggDate) {
    router.push(`/day/${aggDate}`)
  }
}

function goBack() {
  if (typeof window !== 'undefined' && window.history.length > 1) {
    router.back()
  }
  else {
    router.push(`/day/${effectiveToday.value}`)
  }
}

function goToToday() {
  router.push(`/day/${effectiveToday.value}`)
}

function goToSearch() {
  router.push('/search')
}

function goToMenu() {
  router.push('/menu')
}

onMounted(() => {
  void itemsStore.fetchItems()
})
</script>

<template>
  <div class="container">
    <!-- ヘッダー -->
    <header class="todos-header">
      <div class="header-top">
        <button
          type="button"
          class="btn btn-secondary btn-icon"
          :aria-label="$t('戻る')"
          @click="goBack"
        >
          <Icon name="mdi:arrow-left" />
        </button>
        <button
          type="button"
          class="btn btn-secondary"
          @click="goToToday"
        >
          <Icon name="mdi:calendar-today" />
          {{ $t('今日') }}
        </button>
        <hr>
        <button
          type="button"
          class="btn btn-secondary btn-icon"
          :aria-label="$t('検索')"
          @click="goToSearch"
        >
          <Icon name="mdi:magnify" />
        </button>
        <button
          type="button"
          class="btn btn-secondary btn-icon"
          :aria-label="$t('メニュー')"
          @click="goToMenu"
        >
          <Icon name="mdi:menu" />
        </button>
      </div>

      <div class="title-row">
        <h1>
          <Icon name="mdi:checkbox-marked-circle-outline" />
          {{ $t('TODO一覧') }}
        </h1>
        <UiButton
          variant="primary"
          size="small"
          @click="showCreateForm = !showCreateForm"
        >
          <Icon :name="showCreateForm ? 'mdi:chevron-up' : 'mdi:plus'" />
          {{ showCreateForm ? $t('フォームを閉じる') : $t('TODOを追加') }}
        </UiButton>
      </div>
    </header>

    <!-- 新規作成フォーム（既存 ItemForm を再利用・初期値は日時なし） -->
    <div
      v-if="showCreateForm"
      class="create-form-wrapper"
    >
      <ItemForm
        :todo-only="true"
        default-schedule-mode="none"
      />
    </div>

    <!-- フィルター・絞り込みカード -->
    <section class="filter-panel card">
      <!-- フィルタータブ -->
      <div
        class="filter-tabs"
        role="tablist"
        :aria-label="$t('TODOフィルター')"
      >
        <button
          type="button"
          role="tab"
          class="filter-tab"
          :class="{ active: activeFilter === 'unscheduled' }"
          :aria-selected="activeFilter === 'unscheduled'"
          @click="activeFilter = 'unscheduled'"
        >
          <span>{{ $t('日時なし') }}</span>
          <span class="tab-count">{{ filterCounts.unscheduled }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="filter-tab"
          :class="{ active: activeFilter === 'today' }"
          :aria-selected="activeFilter === 'today'"
          @click="activeFilter = 'today'"
        >
          <span>{{ $t('今日') }}</span>
          <span class="tab-count">{{ filterCounts.today }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="filter-tab"
          :class="{ active: activeFilter === 'scheduled' }"
          :aria-selected="activeFilter === 'scheduled'"
          @click="activeFilter = 'scheduled'"
        >
          <span>{{ $t('予定あり') }}</span>
          <span class="tab-count">{{ filterCounts.scheduled }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="filter-tab"
          :class="{ active: activeFilter === 'overdue', overdue: filterCounts.overdue > 0 }"
          :aria-selected="activeFilter === 'overdue'"
          @click="activeFilter = 'overdue'"
        >
          <span>{{ $t('過去の未完了') }}</span>
          <span class="tab-count">{{ filterCounts.overdue }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="filter-tab"
          :class="{ active: activeFilter === 'all' }"
          :aria-selected="activeFilter === 'all'"
          @click="activeFilter = 'all'"
        >
          <span>{{ $t('すべて') }}</span>
          <span class="tab-count">{{ filterCounts.all }}</span>
        </button>
      </div>

      <!-- キーワード検索 -->
      <div class="search-row">
        <UiInput
          id="todo-keyword-search"
          v-model="keyword"
          type="text"
          :placeholder="$t('タイトル・備考で絞り込み...')"
        />
      </div>

      <!-- トグル & 並べ替え -->
      <div class="controls-row">
        <div class="toggle-group">
          <label
            class="toggle-chip"
            :class="{ active: effectiveShowCompleted, disabled: isCompletedToggleDisabled }"
          >
            <input
              v-model="showCompleted"
              type="checkbox"
              :disabled="isCompletedToggleDisabled"
            >
            <Icon name="mdi:check-circle-outline" />
            <span>{{ $t('完了済みを表示') }}</span>
          </label>

          <button
            type="button"
            class="toggle-chip"
            :class="{ active: importantOnly }"
            :aria-pressed="importantOnly"
            @click="importantOnly = !importantOnly"
          >
            <Icon :name="importantOnly ? 'mdi:star' : 'mdi:star-outline'" />
            <span>{{ $t('重要のみ') }}</span>
          </button>
        </div>

        <div class="sort-control">
          <label
            for="todo-sort-select"
            class="sort-label"
          >
            <Icon name="mdi:sort" />
            <span>{{ $t('並べ替え') }}</span>
          </label>
          <UiSelect
            id="todo-sort-select"
            v-model="sortKey"
          >
            <option value="created_desc">
              {{ $t('作成日時が新しい順') }}
            </option>
            <option value="created_asc">
              {{ $t('作成日時が古い順') }}
            </option>
            <option value="scheduled_asc">
              {{ $t('予定日時が近い順') }}
            </option>
            <option value="title_asc">
              {{ $t('タイトル順') }}
            </option>
            <option value="important_first">
              {{ $t('重要優先') }}
            </option>
          </UiSelect>
        </div>
      </div>

      <p
        v-if="isCompletedToggleDisabled"
        class="overdue-note"
      >
        <Icon name="mdi:information-outline" />
        <span>{{ $t('「過去の未完了」では未完了のTODOのみ表示されます') }}</span>
      </p>
    </section>

    <!-- 一覧セクション -->
    <section class="todos-list-section">
      <div class="list-header">
        <h2>
          <Icon name="mdi:format-list-bulleted" />
          {{ $t('TODO') }}
        </h2>
        <span class="result-count">{{ filteredTodos.length }}{{ $t('件') }}</span>
      </div>

      <div
        v-if="filteredTodos.length === 0"
        class="empty-state card"
      >
        <Icon
          name="mdi:inbox-outline"
          class="empty-icon"
        />
        <p>{{ $t('該当するTODOはありません') }}</p>
        <UiButton
          v-if="!showCreateForm"
          variant="primary"
          size="small"
          @click="showCreateForm = true"
        >
          <Icon name="mdi:plus" />
          {{ $t('TODOを追加') }}
        </UiButton>
      </div>

      <div
        v-else
        class="todos-list"
      >
        <ItemCard
          v-for="item in filteredTodos"
          :key="item.id"
          :item="item"
          :show-date="true"
          :clickable="hasNavigableDay(item)"
          @click="handleCardClick(item)"
        />
      </div>
    </section>
  </div>
</template>

<style lang="scss" scoped>
.todos-header {
  margin-bottom: 16px;
}

.header-top {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;

  hr {
    flex-grow: 1;
    margin: 0 4px;
    border: none;
  }
}

.title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;

  h1 {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 20px;
    font-weight: 600;
    margin: 0;
  }
}

.create-form-wrapper {
  margin-bottom: 16px;
}

.filter-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 20px;
}

.filter-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.filter-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid #d9dee5;
  border-radius: 18px;
  background-color: #ffffff;
  color: #555;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.15s ease;

  &:hover {
    background-color: #f5f7fa;
  }

  .tab-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 20px;
    height: 20px;
    padding: 0 6px;
    border-radius: 10px;
    background-color: rgba(74, 144, 217, 0.12);
    color: #4a90d9;
    font-size: 11px;
    font-weight: 600;
  }

  &.overdue:not(.active) .tab-count {
    background-color: rgba(244, 67, 54, 0.12);
    color: #d32f2f;
  }

  &.active {
    background-color: #4a90d9;
    border-color: #4a90d9;
    color: #ffffff;

    .tab-count {
      background-color: rgba(255, 255, 255, 0.25);
      color: #ffffff;
    }
  }

  .dark-mode & {
    background-color: #2a2a2a;
    border-color: #444;
    color: #d0d0d0;

    &:hover {
      background-color: #333;
    }

    .tab-count {
      background-color: rgba(74, 144, 217, 0.22);
      color: #90caf9;
    }

    &.overdue:not(.active) .tab-count {
      background-color: rgba(244, 67, 54, 0.22);
      color: #ef9a9a;
    }

    &.active {
      background-color: #4a90d9;
      border-color: #4a90d9;
      color: #ffffff;

      .tab-count {
        background-color: rgba(255, 255, 255, 0.25);
        color: #ffffff;
      }
    }
  }
}

.controls-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.toggle-group {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.toggle-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid #d9dee5;
  border-radius: 8px;
  background-color: #ffffff;
  color: #555;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.15s ease;

  input[type='checkbox'] {
    margin: 0;
  }

  &.active {
    background-color: #e3f2fd;
    border-color: #4a90d9;
    color: #1976d2;
  }

  &.disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .dark-mode & {
    background-color: #2a2a2a;
    border-color: #444;
    color: #d0d0d0;

    &.active {
      background-color: rgba(74, 144, 217, 0.25);
      border-color: #4a90d9;
      color: #90caf9;
    }
  }
}

.sort-control {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 190px;

  .sort-label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    font-weight: 600;
    color: #666;
    white-space: nowrap;

    .dark-mode & {
      color: #b0b0b0;
    }
  }

  @media (max-width: 600px) {
    width: 100%;
  }
}

.overdue-note {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #666;
  margin: 0;

  .dark-mode & {
    color: #b0b0b0;
  }
}

.todos-list-section {
  .list-header {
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
      margin: 0;

      .dark-mode & {
        color: #b0b0b0;
      }
    }

    .result-count {
      font-size: 13px;
      font-weight: 600;
      color: #4a90d9;
      background-color: rgba(74, 144, 217, 0.12);
      padding: 4px 10px;
      border-radius: 12px;

      .dark-mode & {
        background-color: rgba(74, 144, 217, 0.22);
        color: #90caf9;
      }
    }
  }
}

.todos-list {
  display: flex;
  flex-direction: column;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 40px 16px;
  text-align: center;

  .empty-icon {
    font-size: 52px;
    color: #ccc;

    .dark-mode & {
      color: #555;
    }
  }

  p {
    font-size: 14px;
    color: #666;
    margin: 0;

    .dark-mode & {
      color: #b0b0b0;
    }
  }
}

@media (max-width: 380px) {
  .title-row h1 {
    font-size: 18px;
  }

  .filter-tab {
    padding: 5px 8px;
    font-size: 12px;
  }
}
</style>
