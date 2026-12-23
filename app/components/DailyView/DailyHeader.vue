<script setup lang="ts">
/**
 * 日次ビューのヘッダーコンポーネント
 * 日付の表示と前後日へのナビゲーション、月表示・TODO一覧・検索・メニューへの導線を提供
 */
withDefaults(defineProps<{
  displayDate: string
  unscheduledTodoCount?: number
}>(), {
  unscheduledTodoCount: 0,
})

const emit = defineEmits<{
  previous: []
  next: []
  goToMonth: []
  goToTodos: []
  goToMenu: []
  goToSearch: []
}>()
</script>

<template>
  <header class="daily-header">
    <div class="header-top">
      <button
        type="button"
        class="btn btn-secondary"
        @click="emit('goToMonth')"
      >
        <Icon name="mdi:calendar-month" />
        <span class="month-btn-label">{{ $t('月表示へ') }}</span>
      </button>
      <button
        type="button"
        class="btn btn-secondary todos-nav-btn"
        :aria-label="$t('TODO一覧（日時なし未完了 {count}件）', { count: unscheduledTodoCount })"
        @click="emit('goToTodos')"
      >
        <Icon name="mdi:checkbox-marked-circle-outline" />
        <span class="todos-btn-label">{{ $t('TODO') }}</span>
        <span
          class="todos-count-badge"
          :class="{ 'has-items': unscheduledTodoCount > 0 }"
        >
          {{ unscheduledTodoCount }}
        </span>
      </button>
      <hr>
      <button
        type="button"
        class="btn btn-secondary btn-icon"
        :aria-label="$t('検索')"
        @click="emit('goToSearch')"
      >
        <Icon name="mdi:magnify" />
      </button>
      <button
        type="button"
        class="btn btn-secondary btn-icon menu-btn"
        :aria-label="$t('メニュー')"
        @click="emit('goToMenu')"
      >
        <Icon name="mdi:menu" />
      </button>
    </div>
    <div class="nav-row">
      <button
        type="button"
        class="btn btn-secondary btn-icon"
        :aria-label="$t('前日へ')"
        @click="emit('previous')"
      >
        <Icon name="mdi:chevron-left" />
      </button>
      <h1>{{ displayDate }}</h1>
      <button
        type="button"
        class="btn btn-secondary btn-icon"
        :aria-label="$t('翌日へ')"
        @click="emit('next')"
      >
        <Icon name="mdi:chevron-right" />
      </button>
    </div>
  </header>
</template>

<style lang="scss" scoped>
.daily-header {
  display: flex;
  flex-direction: column;
  align-items: center;
  margin-bottom: 24px;
}

.header-top {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  width: 100%;
  margin-bottom: 8px;
  gap: 8px;

  hr {
    flex-grow: 1;
    margin: 0 4px;
    border: none;
  }
}

.todos-nav-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.todos-count-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 10px;
  font-size: 11px;
  font-weight: 700;
  background-color: rgba(120, 120, 120, 0.16);
  color: #666;

  &.has-items {
    background-color: #4a90d9;
    color: #ffffff;
  }

  .dark-mode & {
    background-color: rgba(255, 255, 255, 0.14);
    color: #ccc;

    &.has-items {
      background-color: #4a90d9;
      color: #ffffff;
    }
  }
}

.nav-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;

  h1 {
    font-size: 18px;
    font-weight: 600;
    min-width: 160px;
    text-align: center;
  }

  @media (min-width: 500px) {
    gap: 16px;

    h1 {
      font-size: 20px;
      min-width: 180px;
    }
  }
}

@media (max-width: 380px) {
  .daily-header {
    margin-bottom: 16px;
  }

  .header-top {
    gap: 6px;
  }

  .todos-btn-label {
    display: none;
  }

  .nav-row {
    gap: 8px;

    h1 {
      font-size: 16px;
      min-width: 140px;
    }
  }
}
</style>
