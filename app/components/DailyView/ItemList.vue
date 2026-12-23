<script setup lang="ts">
/**
 * 日次アイテム一覧コンポーネント
 * - 日付のみ TODO をタイムラインより上の「時刻未定のTODO」セクションに表示
 * - 時刻指定アイテムをタイムラインとして表示
 * - 日時なし完了済み TODO を「予定なしで完了したTODO」実績セクションに表示
 * ※ 後方互換として items prop 単体渡しにも対応（内部で 3 セクションへ重複なく分類）
 */
import type { Item } from '~/types/item'
import ItemCard from '~/components/shared/ItemCard.vue'

const props = withDefaults(defineProps<{
  items?: Item[]
  dateOnlyTodos?: Item[]
  timelineItems?: Item[]
  completedUnscheduledTodos?: Item[]
}>(), {
  items: () => [],
})

const resolvedDateOnlyTodos = computed(() =>
  props.dateOnlyTodos ?? props.items.filter(item => item.schedule_mode === 'date'),
)

const resolvedTimelineItems = computed(() =>
  props.timelineItems ?? props.items.filter(item => item.schedule_mode === 'datetime'),
)

const resolvedCompletedUnscheduledTodos = computed(() =>
  props.completedUnscheduledTodos ?? props.items.filter(item => item.schedule_mode === 'none' && item.is_completed),
)

const isEmpty = computed(() =>
  resolvedDateOnlyTodos.value.length === 0
  && resolvedTimelineItems.value.length === 0
  && resolvedCompletedUnscheduledTodos.value.length === 0,
)
</script>

<template>
  <section class="item-list">
    <div
      v-if="isEmpty"
      class="empty-section"
    >
      <h2>
        <Icon name="mdi:format-list-bulleted" />
        {{ $t('アイテム一覧') }}
      </h2>
      <div class="empty-state">
        <Icon
          name="mdi:inbox-outline"
          class="empty-icon"
        />
        <p>{{ $t('この日のアイテムはありません') }}</p>
      </div>
    </div>

    <template v-else>
      <!-- 1. 時刻未定のTODO（タイムラインより上に表示） -->
      <div
        v-if="resolvedDateOnlyTodos.length > 0"
        class="item-section date-only-section"
      >
        <h2>
          <Icon name="mdi:calendar-blank-outline" />
          <span>{{ $t('時刻未定のTODO') }}</span>
          <span class="section-count">{{ resolvedDateOnlyTodos.length }}</span>
        </h2>
        <div class="items">
          <ItemCard
            v-for="item in resolvedDateOnlyTodos"
            :key="item.id"
            :item="item"
          />
        </div>
      </div>

      <!-- 2. タイムライン（日時指定アイテム） -->
      <div
        v-if="resolvedTimelineItems.length > 0"
        class="item-section timeline-section"
      >
        <h2>
          <Icon name="mdi:format-list-bulleted" />
          <span>{{ $t('アイテム一覧') }}</span>
          <span class="section-count">{{ resolvedTimelineItems.length }}</span>
        </h2>
        <div class="items">
          <ItemCard
            v-for="item in resolvedTimelineItems"
            :key="item.id"
            :item="item"
          />
        </div>
      </div>

      <!-- 3. 予定なしで完了したTODO（実績セクション） -->
      <div
        v-if="resolvedCompletedUnscheduledTodos.length > 0"
        class="item-section completed-unscheduled-section"
      >
        <h2>
          <Icon name="mdi:check-circle-outline" />
          <span>{{ $t('予定なしで完了したTODO') }}</span>
          <span class="section-count">{{ resolvedCompletedUnscheduledTodos.length }}</span>
        </h2>
        <div class="items">
          <ItemCard
            v-for="item in resolvedCompletedUnscheduledTodos"
            :key="item.id"
            :item="item"
          />
        </div>
      </div>
    </template>
  </section>
</template>

<style lang="scss" scoped>
.item-list {
  margin-top: 24px;
  display: flex;
  flex-direction: column;
  gap: 20px;

  h2 {
    font-size: 16px;
    font-weight: 600;
    margin-bottom: 12px;
    color: #666;
    display: flex;
    align-items: center;
    gap: 6px;

    // ダークモード対応
    .dark-mode & {
      color: #b0b0b0;
    }
  }
}

.section-count {
  font-size: 12px;
  font-weight: 600;
  color: #4a90d9;
  background-color: rgba(74, 144, 217, 0.12);
  padding: 2px 8px;
  border-radius: 10px;

  .dark-mode & {
    background-color: rgba(74, 144, 217, 0.22);
    color: #90caf9;
  }
}

.items {
  display: flex;
  flex-direction: column;
}

.empty-state {
  .empty-icon {
    font-size: 48px;
    color: #ccc;
    margin-bottom: 8px;

    // ダークモード対応
    .dark-mode & {
      color: #555;
    }
  }
}
</style>
