<script setup lang="ts">
/**
 * アイテムカードコンポーネント
 * アイテムの情報を表示し、完了状態の切り替えと編集機能を提供
 */
import type { Item } from '~/types/item'
import { useItemsStore } from '~/stores/items'
import { useSettingsStore } from '~/stores/settings'
import { formatTime, formatDisplayDate, getEffectiveDateForTime } from '~/utils/dateHelpers'
import { formatCurrency } from '~/utils/formatters'
import ItemEditModal from '~/components/shared/ItemEditModal.vue'
import TodoScheduleQuickMenu from '~/components/shared/TodoScheduleQuickMenu.vue'
import ExpenseCategoryBadge from '~/components/shared/ExpenseCategoryBadge.vue'

const props = defineProps<{
  item: Item
  clickable?: boolean
  showDate?: boolean // 日付を表示するかどうか（検索画面・TODO専用画面用）
}>()

const emit = defineEmits<{
  click: []
}>()

function handleClick() {
  if (props.clickable) {
    emit('click')
  }
}

const itemsStore = useItemsStore()
const settingsStore = useSettingsStore()
const categories = useExpenseCategoriesStore()
const { t } = useI18n()
const category = computed(() => props.item.type === 'expense' && props.item.categoryId
  ? categories.byId.get(props.item.categoryId)
  : undefined)

const showEditModal = ref(false)
const showQuickSchedule = ref(false)

/**
 * 完了状態を切り替える
 */
async function handleToggleComplete() {
  await itemsStore.toggleComplete(props.item.id)
}

/**
 * 重要フラグを切り替える
 */
async function handleToggleImportant() {
  await itemsStore.toggleImportant(props.item.id)
}

/**
 * 編集モーダルを開く
 */
function handleEdit() {
  showEditModal.value = true
}

/**
 * 編集モーダルを閉じる
 */
function handleCloseModal() {
  showEditModal.value = false
}

/**
 * アイテム種別のラベルを取得
 */
const typeLabel = computed(() => {
  switch (props.item.type) {
    case 'todo': return 'TODO'
    case 'expense': return t('支出')
    case 'income': return t('収入')
    default: return ''
  }
})

/**
 * 表示用の日付ラベル（showDate=true 時に Invalid Date を発生させない）
 */
const displayDateLabel = computed(() => {
  if (props.item.schedule_mode === 'datetime') {
    return formatDisplayDate(props.item.scheduled_at)
  }
  if (props.item.schedule_mode === 'date') {
    return formatDisplayDate(props.item.scheduled_date)
  }
  if (props.item.is_completed && props.item.executed_at) {
    return formatDisplayDate(getEffectiveDateForTime(props.item.executed_at, settingsStore.dateChangeLine))
  }
  return ''
})

/**
 * 予定通りに実行されたかどうかを判定（datetime モードかつ実行時刻がある場合のみ）
 */
const executionStatus = computed(() => {
  if (props.item.schedule_mode !== 'datetime' || !props.item.executed_at) return null

  const scheduled = new Date(props.item.scheduled_at)
  const executed = new Date(props.item.executed_at)

  // 同じ時刻（分単位で比較）の場合は「予定通り」
  const scheduledMinutes = scheduled.getHours() * 60 + scheduled.getMinutes()
  const executedMinutes = executed.getHours() * 60 + executed.getMinutes()

  if (scheduledMinutes === executedMinutes) {
    return 'on-time' // 予定通り
  }
  else if (executedMinutes < scheduledMinutes) {
    return 'early' // 早め
  }
  else {
    return 'late' // 遅れ
  }
})
</script>

<template>
  <div
    class="item-card card"
    :class="[`type-${item.type}`, { completed: item.is_completed, important: item.is_important }]"
  >
    <div class="item-header">
      <UiCheckbox
        :model-value="item.is_completed"
        :aria-label="$t('完了状態を切り替え')"
        @update:model-value="handleToggleComplete"
      />
      <div class="item-info">
        <!-- 日付（showDateがtrueかつ表示すべき日付がある場合） -->
        <span
          v-if="showDate && displayDateLabel"
          class="date"
        >
          <Icon
            name="mdi:calendar"
            class="date-icon"
          />
          {{ displayDateLabel }}
        </span>
        <!-- 予定時刻（datetime） -->
        <span
          v-if="item.schedule_mode === 'datetime'"
          class="time scheduled"
        >
          <Icon
            name="mdi:clock-outline"
            class="time-icon"
          />
          {{ formatTime(item.scheduled_at) }}
        </span>
        <!-- 時刻未定バッジ（date） -->
        <span
          v-else-if="item.schedule_mode === 'date'"
          class="time scheduled schedule-tag-date"
        >
          <Icon
            name="mdi:calendar-blank-outline"
            class="time-icon"
          />
          {{ $t('時刻未定') }}
        </span>
        <!-- 日時なしバッジ（none） -->
        <span
          v-else
          class="time scheduled schedule-tag-none"
        >
          <Icon
            name="mdi:calendar-remove-outline"
            class="time-icon"
          />
          {{ $t('日時なし') }}
        </span>
        <!-- 実行・完了時刻（設定されている場合表示） -->
        <span
          v-if="item.executed_at"
          class="time executed"
          :class="executionStatus ?? 'neutral'"
        >
          <Icon
            name="mdi:check-circle-outline"
            class="time-icon"
          />
          {{ formatTime(item.executed_at) }}
        </span>
        <span :class="`type-badge type-badge-${item.type}`">{{ typeLabel }}</span>
      </div>
    </div>

    <div
      class="item-content"
      :role="clickable ? 'button' : undefined"
      :tabindex="clickable ? 0 : undefined"
      @click="handleClick"
      @keydown.enter="handleClick"
    >
      <h3 class="title">
        {{ item.title }}
      </h3>
      <ExpenseCategoryBadge
        v-if="category"
        :category="category"
      />
      <!-- 備考がある場合表示 -->
      <p
        v-if="item.notes"
        class="notes"
      >
        {{ item.notes }}
      </p>
      <!-- 食事ログサマリー -->
      <div
        v-if="item.mealLog"
        class="meal-log-summary"
      >
        <div class="meal-log-info">
          <Icon
            name="mdi:food"
            class="meal-icon"
          />
          <span
            v-if="item.mealLog.calories"
            class="calories"
          >
            {{ item.mealLog.calories }}kcal
          </span>
          <span
            v-if="item.mealLog.protein"
            class="nutrient"
          >
            P: {{ item.mealLog.protein }}g
          </span>
          <span
            v-if="item.mealLog.carbs"
            class="nutrient"
          >
            C: {{ item.mealLog.carbs }}g
          </span>
          <span
            v-if="item.mealLog.fat"
            class="nutrient"
          >
            F: {{ item.mealLog.fat }}g
          </span>
        </div>
        <div
          v-if="item.mealLog.photo"
          class="meal-photo-thumb"
        >
          <img
            :src="item.mealLog.photo"
            alt="Meal"
          >
        </div>
      </div>
      <!-- アルバム写真サマリー -->
      <div
        v-if="item.photos && item.photos.length > 0"
        class="album-summary"
      >
        <div class="album-icon-label">
          <Icon
            name="mdi:image-multiple"
            class="album-icon"
          />
          <span>{{ item.photos.length }}{{ $t('枚') }}</span>
        </div>
        <div class="album-thumbs">
          <div
            v-for="(photo, index) in item.photos.slice(0, 3)"
            :key="index"
            class="album-photo-thumb"
          >
            <img
              :src="photo"
              :alt="`Photo ${index + 1}`"
            >
          </div>
          <div
            v-if="item.photos.length > 3"
            class="more-indicator"
          >
            +{{ item.photos.length - 3 }}
          </div>
        </div>
      </div>
      <div
        v-if="item.amount > 0"
        class="amount-display"
      >
        <span :class="`amount amount-${item.type}`">
          {{ formatCurrency(item.amount) }}
        </span>
      </div>
    </div>

    <div class="item-actions">
      <UiButton
        v-if="item.type === 'todo'"
        variant="secondary"
        icon
        :aria-label="$t('予定を設定')"
        @click.stop="showQuickSchedule = true"
      >
        <Icon name="mdi:calendar-clock" />
      </UiButton>
      <UiButton
        v-if="item.type === 'todo'"
        variant="secondary"
        icon
        :aria-label="item.is_important ? $t('重要フラグを解除') : $t('重要としてマーク')"
        @click.stop="handleToggleImportant"
      >
        <Icon
          :name="item.is_important ? 'mdi:star' : 'mdi:star-outline'"
          :class="{ important: item.is_important }"
        />
      </UiButton>
      <UiButton
        variant="secondary"
        icon
        :aria-label="$t('編集')"
        @click.stop="handleEdit"
      >
        <Icon name="mdi:pencil" />
      </UiButton>
    </div>

    <TodoScheduleQuickMenu
      v-if="item.type === 'todo' && showQuickSchedule"
      :show="showQuickSchedule"
      :item="item"
      @close="showQuickSchedule = false"
    />

    <ItemEditModal
      v-if="showEditModal"
      :item="item"
      @close="handleCloseModal"
    />
  </div>
</template>

<style lang="scss" scoped>
$important-color: #ffc107; // 重要タスクの強調色（アンバー/ゴールド）

.item-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  transition: all 0.2s ease;

  &.type-todo {
    border-left: 3px solid #2196f3;
  }

  &.type-expense {
    border-left: 3px solid #f44336;
  }

  &.type-income {
    border-left: 3px solid #4caf50;
  }

  // 重要タスクの強調スタイル
  &.important {
    border-left: 4px solid $important-color;
    background: rgba($important-color, 0.07);
    box-shadow: 0 2px 12px rgba($important-color, 0.18);

    // ダークモード対応
    .dark-mode & {
      background: rgba($important-color, 0.1);
      box-shadow: 0 2px 12px rgba($important-color, 0.25);
    }
  }
}

.item-header {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.item-info {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;

  .date {
    font-size: 11px;
    font-weight: 600;
    color: #4a90d9;
    display: flex;
    align-items: center;
    gap: 2px;

    .date-icon {
      font-size: 10px;
    }
  }

  .time {
    font-size: 11px;
    font-weight: 500;
    display: flex;
    align-items: center;
    gap: 2px;

    .time-icon {
      font-size: 10px;
    }

    &.scheduled {
      color: #666;

      // ダークモード対応
      .dark-mode & {
        color: #b0b0b0;
      }

      &.schedule-tag-date {
        color: #1976d2;

        .dark-mode & {
          color: #90caf9;
        }
      }

      &.schedule-tag-none {
        color: #757575;

        .dark-mode & {
          color: #9e9e9e;
        }
      }
    }

    &.executed {
      font-size: 10px;

      &.on-time {
        color: #4caf50;
      }

      &.early {
        color: #2196f3;
      }

      &.late {
        color: #f44336;
      }

      &.neutral {
        color: #4caf50;
      }
    }
  }
}

.item-content {
  flex: 1;
  min-width: 0;

  .title {
    font-size: 15px;
    font-weight: 500;
    margin-bottom: 2px;
    word-break: break-word;
    line-height: 1.3;
  }

  .notes {
    font-size: 12px;
    color: #666;
    margin: 4px 0;
    word-break: break-word;
    line-height: 1.4;

    // ダークモード対応
    .dark-mode & {
      color: #b0b0b0;
    }
  }

  .meal-log-summary {
    margin-top: 6px;
    padding: 6px 10px;
    background: #f5f7fa;
    border-radius: 6px;
    display: flex;
    align-items: center;
    gap: 8px;

    .dark-mode & {
      background: #2a2a2a;
    }

    .meal-log-info {
      flex: 1;
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      font-size: 11px;

      .meal-icon {
        color: #ff9800;
        font-size: 14px;
      }

      .calories {
        font-weight: 600;
        color: #ff9800;
      }

      .nutrient {
        color: #666;
        font-size: 10px;

        .dark-mode & {
          color: #999;
        }
      }
    }

    .meal-photo-thumb {
      width: 40px;
      height: 40px;
      border-radius: 4px;
      overflow: hidden;
      flex-shrink: 0;

      img {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
    }
  }

  .album-summary {
    margin-top: 6px;
    padding: 6px 10px;
    background: #f5f7fa;
    border-radius: 6px;
    display: flex;
    align-items: center;
    gap: 8px;

    .dark-mode & {
      background: #2a2a2a;
    }

    .album-icon-label {
      display: flex;
      align-items: center;
      gap: 4px;
      font-size: 11px;
      font-weight: 500;
      color: #666;

      .dark-mode & {
        color: #999;
      }

      .album-icon {
        font-size: 14px;
        color: #4a90d9;
      }
    }

    .album-thumbs {
      flex: 1;
      display: flex;
      gap: 4px;
      align-items: center;

      .album-photo-thumb {
        width: 40px;
        height: 40px;
        border-radius: 4px;
        overflow: hidden;
        flex-shrink: 0;

        img {
          width: 100%;
          height: 100%;
          object-fit: cover;
        }
      }

      .more-indicator {
        font-size: 10px;
        color: #666;
        font-weight: 500;

        .dark-mode & {
          color: #999;
        }
      }
    }
  }
}

.amount-display {
  margin-top: 4px;

  .amount {
    font-size: 14px;
  }
}

.item-actions {
  display: flex;
  gap: 4px;
  flex-shrink: 0;

  .important {
    color: $important-color;
  }
}

@media (max-width: 600px) {
  .item-card {
    gap: 8px;
    padding: 10px 12px;
  }

  .item-content .title {
    font-size: 14px;
  }

  .amount-display .amount {
    font-size: 13px;
  }
}

@media (max-width: 380px) {
  .item-card {
    gap: 6px;
    padding: 8px 10px;
  }

  .item-info .time {
    font-size: 10px;
  }

  .item-content .title {
    font-size: 13px;
  }
}
</style>
