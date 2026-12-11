<script setup lang="ts">
/**
 * 月間ログインカレンダー（スタンプ帳）コンポーネント
 * 利用済み・未利用・当日・未来日を区別してスタンプ形式で表示し、
 * 過去月参照・カテゴリ切替・日付タップによる詳細表示と日画面遷移を提供します。
 */
import dayjs from 'dayjs'
import type { DailyActivity } from '~/types/item'
import { formatTime } from '~/utils/dateHelpers'
import {
  STREAK_CATEGORIES,
  buildStampCalendarMonth,
  type StampCalendarCell,
  type StreakCategoryId,
  type StreakCategoryMeta,
} from '~/utils/streak'

const props = defineProps<{
  /** 初期表示およびページ連動の対象年月（YYYY-MM） */
  yearMonth: string
  /** 表示中のカテゴリID */
  selectedCategory: StreakCategoryId
  /** カテゴリごとの対象日付リスト */
  datesByCategory: Record<StreakCategoryId, string[]>
  /** 日別の初回利用履歴マップ（Tasket利用の初回起動時刻表示用） */
  activitiesByDate: ReadonlyMap<string, DailyActivity>
  /** 日付変更線を加味した実効今日（YYYY-MM-DD） */
  today: string
}>()

const emit = defineEmits<{
  'update:yearMonth': [yearMonth: string]
  'update:selectedCategory': [category: StreakCategoryId]
  'selectDay': [date: string]
}>()

const { t, locale } = useI18n()

// スタンプ帳内の表示月（親の連続記録カードと共有し、ページ遷移・カード内切替の双方で同期する）
const displayYearMonth = ref(props.yearMonth)
const selectedDate = ref<string | null>(null)

const currentMonth = computed(() => props.today.slice(0, 7))
const isCurrentMonth = computed(() => displayYearMonth.value === currentMonth.value)

/** クイック切替ピルに表示するカテゴリ（詳細カテゴリが選択中の場合はそのチップも表示） */
const filterCategories = computed<StreakCategoryMeta[]>(() => {
  const quick = STREAK_CATEGORIES.filter(category => category.quickFilter)
  const active = STREAK_CATEGORIES.find(category => category.id === props.selectedCategory)
  if (active && !active.quickFilter) {
    return [...quick, active]
  }
  return quick
})

const activeCategoryMeta = computed<StreakCategoryMeta>(() => {
  return STREAK_CATEGORIES.find(category => category.id === props.selectedCategory) ?? STREAK_CATEGORIES[0]!
})

const isUsageCategory = computed(() => props.selectedCategory === 'usage')

const weekdayKeys = [
  'weekday.sun',
  'weekday.mon',
  'weekday.tue',
  'weekday.wed',
  'weekday.thu',
  'weekday.fri',
  'weekday.sat',
] as const

const calendarMonth = computed(() => {
  const dates = props.datesByCategory[props.selectedCategory] ?? []
  return buildStampCalendarMonth(
    dates,
    displayYearMonth.value,
    props.today,
    isUsageCategory.value ? props.activitiesByDate : undefined,
  )
})

/** ロケールに応じた対象年月の表示 */
const formattedDisplayMonth = computed(() => {
  const d = dayjs(`${displayYearMonth.value}-01`)
  if (!d.isValid()) return displayYearMonth.value
  if (locale.value === 'en') {
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'long',
    }).format(d.toDate())
  }
  return d.format('YYYY年M月')
})

const selectedCell = computed<StampCalendarCell | null>(() => {
  if (!selectedDate.value) return null
  const found = calendarMonth.value.cells.find(cell => cell.date === selectedDate.value)
  if (!found || found.isFuture) return null
  return found
})

const formattedSelectedDate = computed(() => {
  if (!selectedCell.value?.date) return ''
  const d = dayjs(selectedCell.value.date)
  if (!d.isValid()) return selectedCell.value.date
  if (locale.value === 'en') {
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(d.toDate())
  }
  return d.format('YYYY年M月D日')
})

function formatCellStatusLabel(cell: StampCalendarCell): string {
  if (cell.isFuture) return t('未来日')
  if (cell.isRecorded) {
    return isUsageCategory.value ? t('利用済み') : t('記録済み')
  }
  return isUsageCategory.value ? t('未利用') : t('未記録')
}

function getCellAriaLabel(cell: StampCalendarCell): string {
  if (!cell.date) return ''
  const statusText = formatCellStatusLabel(cell)
  return cell.isToday
    ? `${cell.date} ${t('当日')}・${statusText}`
    : `${cell.date} ${statusText}`
}

function selectCategory(categoryId: StreakCategoryId) {
  emit('update:selectedCategory', categoryId)
}

function setDisplayYearMonth(nextMonth: string) {
  displayYearMonth.value = nextMonth
  selectedDate.value = null
  emit('update:yearMonth', nextMonth)
}

function shiftMonth(delta: number) {
  const base = dayjs(`${displayYearMonth.value}-01`)
  if (!base.isValid()) return
  setDisplayYearMonth(base.add(delta, 'month').format('YYYY-MM'))
}

function goToCurrentMonth() {
  setDisplayYearMonth(currentMonth.value)
}

function handleCellClick(cell: StampCalendarCell) {
  if (!cell.date || cell.isFuture) return
  selectedDate.value = selectedDate.value === cell.date ? null : cell.date
}

function openSelectedDay() {
  if (selectedCell.value?.date) {
    emit('selectDay', selectedCell.value.date)
  }
}

// 親（StreakCard / ページ遷移）の表示月変更に追従し、選択中日付をクリアして不整合を防ぐ
watch(() => props.yearMonth, (nextMonth) => {
  if (displayYearMonth.value !== nextMonth) {
    displayYearMonth.value = nextMonth
    selectedDate.value = null
  }
})

// 実効日付変更などで選択中日付が未来日・別月になった場合は選択を解除する
watch([calendarMonth, () => props.today], () => {
  if (!selectedDate.value) return
  const cell = calendarMonth.value.cells.find(entry => entry.date === selectedDate.value)
  if (!cell || cell.isFuture) {
    selectedDate.value = null
  }
})

defineExpose({
  goToCurrentMonth,
  displayYearMonth,
})
</script>

<template>
  <div
    class="stamp-calendar"
    :style="{ '--stamp-color': activeCategoryMeta.color }"
  >
    <!-- カテゴリ切替ピル -->
    <div
      class="stamp-calendar__categories"
      role="tablist"
      :aria-label="t('スタンプ帳の表示カテゴリ')"
    >
      <button
        v-for="category in filterCategories"
        :key="category.id"
        type="button"
        role="tab"
        class="stamp-calendar__cat-pill"
        :class="{ 'is-active': category.id === selectedCategory }"
        :aria-selected="category.id === selectedCategory"
        :data-category="category.id"
        @click="selectCategory(category.id)"
      >
        <Icon
          :name="category.icon"
          aria-hidden="true"
        />
        <span>{{ t(category.label) }}</span>
      </button>
    </div>

    <!-- 月切替ヘッダー＆対象月サマリー -->
    <div class="stamp-calendar__toolbar">
      <div class="stamp-calendar__month-nav">
        <button
          type="button"
          class="stamp-calendar__nav-btn"
          :aria-label="t('前月へ')"
          data-testid="stamp-prev-month"
          @click="shiftMonth(-1)"
        >
          <Icon
            name="mdi:chevron-left"
            aria-hidden="true"
          />
        </button>
        <strong
          class="stamp-calendar__month-title"
          data-testid="stamp-month-title"
        >
          {{ formattedDisplayMonth }}
        </strong>
        <button
          type="button"
          class="stamp-calendar__nav-btn"
          :aria-label="t('翌月へ')"
          data-testid="stamp-next-month"
          @click="shiftMonth(1)"
        >
          <Icon
            name="mdi:chevron-right"
            aria-hidden="true"
          />
        </button>
        <button
          v-if="!isCurrentMonth"
          type="button"
          class="stamp-calendar__today-btn"
          data-testid="stamp-current-month"
          @click="goToCurrentMonth"
        >
          {{ t('今月') }}
        </button>
      </div>

      <div
        class="stamp-calendar__month-summary"
        data-testid="stamp-month-summary"
      >
        <span class="stamp-calendar__month-label">
          {{ isUsageCategory ? t('対象月の利用') : t('対象月の記録') }}
        </span>
        <strong>
          {{ t('{recorded} / {total}日', { recorded: calendarMonth.recordedDays, total: calendarMonth.daysInMonth }) }}
        </strong>
        <span class="stamp-calendar__month-rate">({{ calendarMonth.completionRate }}%)</span>
      </div>
    </div>

    <!-- 対象月の進捗バー -->
    <div
      class="stamp-calendar__month-bar"
      aria-hidden="true"
    >
      <div
        class="stamp-calendar__month-bar-fill"
        :style="{ width: `${calendarMonth.completionRate}%` }"
      />
    </div>

    <!-- 曜日ヘッダー -->
    <div
      class="stamp-calendar__weekdays"
      aria-hidden="true"
    >
      <span
        v-for="(key, index) in weekdayKeys"
        :key="key"
        class="stamp-calendar__weekday"
        :class="{
          'is-sunday': index === 0,
          'is-saturday': index === 6,
        }"
      >
        {{ t(key) }}
      </span>
    </div>

    <!-- 7列スタンプ帳グリッド -->
    <div
      class="stamp-calendar__grid"
      role="grid"
      :aria-label="t('月間スタンプ帳')"
    >
      <template
        v-for="(cell, index) in calendarMonth.cells"
        :key="cell.date ?? `empty-${index}`"
      >
        <div
          v-if="cell.state === 'empty'"
          class="stamp-calendar__cell stamp-calendar__cell--empty"
          aria-hidden="true"
        />
        <button
          v-else
          type="button"
          class="stamp-calendar__cell"
          :class="[
            `stamp-calendar__cell--${cell.state}`,
            {
              'is-sunday': cell.dayOfWeek === 0,
              'is-saturday': cell.dayOfWeek === 6,
              'is-selected': selectedDate === cell.date,
            },
          ]"
          :disabled="cell.isFuture"
          :aria-label="getCellAriaLabel(cell)"
          :aria-pressed="selectedDate === cell.date"
          :data-date="cell.date"
          :data-state="cell.state"
          @click="handleCellClick(cell)"
        >
          <span class="stamp-calendar__day-num">{{ cell.day }}</span>
          <span
            class="stamp-calendar__mark"
            aria-hidden="true"
          >
            <Icon
              v-if="cell.isRecorded"
              :name="activeCategoryMeta.icon"
            />
            <span
              v-else-if="!cell.isFuture"
              class="stamp-calendar__empty-slot"
            />
          </span>
        </button>
      </template>
    </div>

    <!-- 履歴0件月の穏やかな案内 -->
    <p
      v-if="calendarMonth.recordedDays === 0"
      class="stamp-calendar__empty-note"
      data-testid="stamp-empty-note"
    >
      {{ t('この月の履歴はまだありません') }}
    </p>

    <!-- 凡例 -->
    <div class="stamp-calendar__legend">
      <span class="stamp-calendar__legend-item">
        <span class="stamp-calendar__legend-swatch stamp-calendar__legend-swatch--stamped" />
        {{ isUsageCategory ? t('利用済み') : t('記録済み') }}
      </span>
      <span class="stamp-calendar__legend-item">
        <span class="stamp-calendar__legend-swatch stamp-calendar__legend-swatch--today" />
        {{ t('当日') }}
      </span>
      <span class="stamp-calendar__legend-item">
        <span class="stamp-calendar__legend-swatch stamp-calendar__legend-swatch--missed" />
        {{ isUsageCategory ? t('未利用') : t('未記録') }}
      </span>
      <span class="stamp-calendar__legend-item">
        <span class="stamp-calendar__legend-swatch stamp-calendar__legend-swatch--future" />
        {{ t('未来日') }}
      </span>
    </div>

    <!-- 日付タップ時のインライン詳細バー -->
    <div
      v-if="selectedCell && selectedCell.date"
      class="stamp-calendar__detail"
      data-testid="stamp-day-detail"
    >
      <div class="stamp-calendar__detail-info">
        <strong class="stamp-calendar__detail-date">{{ formattedSelectedDate }}</strong>
        <span
          class="stamp-calendar__detail-status"
          :class="{ 'is-recorded': selectedCell.isRecorded }"
        >
          {{ formatCellStatusLabel(selectedCell) }}
        </span>
        <span
          v-if="isUsageCategory && selectedCell.firstOpenedAt"
          class="stamp-calendar__detail-time"
        >
          {{ t('初回チェックイン {time}', { time: formatTime(selectedCell.firstOpenedAt) }) }}
        </span>
      </div>
      <UiButton
        variant="secondary"
        class="stamp-calendar__detail-link"
        data-testid="stamp-day-open-btn"
        @click="openSelectedDay"
      >
        {{ t('この日を見る') }}
        <Icon
          name="mdi:chevron-right"
          aria-hidden="true"
        />
      </UiButton>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.stamp-calendar {
  --stamp-color: #4a90d9;

  background-color: #f8fafd;
  border: 1px solid #e4ebf3;
  border-radius: 12px;
  padding: 12px;
  margin: 12px 0;
  max-width: 100%;
  min-width: 0;
  overflow-x: hidden;

  .dark-mode & {
    background-color: #242424;
    border-color: #3d3d3d;
  }

  &__categories {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    padding-bottom: 8px;
    margin-bottom: 10px;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: thin;
  }

  &__cat-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    padding: 6px 10px;
    min-height: 36px;
    border-radius: 999px;
    border: 1px solid #dce3ec;
    background-color: #fff;
    color: #555;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;

    .dark-mode & {
      background-color: #2f2f2f;
      border-color: #444;
      color: #c5c5c5;
    }

    &.is-active {
      background-color: var(--stamp-color);
      border-color: var(--stamp-color);
      color: #fff;
      font-weight: 600;
    }

    &:focus-visible {
      outline: 2px solid #4a90d9;
      outline-offset: 1px;
    }
  }

  &__toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
  }

  &__month-nav {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  &__nav-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 8px;
    border: 1px solid #dce3ec;
    background-color: #fff;
    color: #444;
    cursor: pointer;
    transition: background-color 0.15s ease;

    &:hover {
      background-color: #eef3f9;
    }

    &:focus-visible {
      outline: 2px solid #4a90d9;
      outline-offset: 1px;
    }

    .dark-mode & {
      background-color: #2f2f2f;
      border-color: #444;
      color: #e0e0e0;

      &:hover {
        background-color: #3a3a3a;
      }
    }
  }

  &__month-title {
    font-size: 14px;
    font-weight: 700;
    min-width: 96px;
    text-align: center;
    color: #222;

    .dark-mode & {
      color: #f0f0f0;
    }
  }

  &__today-btn {
    padding: 4px 10px;
    min-height: 32px;
    border-radius: 999px;
    border: 1px solid var(--stamp-color);
    background-color: transparent;
    color: var(--stamp-color);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;

    &:hover {
      background-color: color-mix(in srgb, var(--stamp-color) 12%, transparent);
    }
  }

  &__month-summary {
    display: flex;
    align-items: baseline;
    gap: 4px;
    font-size: 12px;
    color: #555;
    font-variant-numeric: tabular-nums;

    strong {
      font-size: 13px;
      color: #222;
    }

    .dark-mode & {
      color: #b5b5b5;

      strong {
        color: #f0f0f0;
      }
    }
  }

  &__month-rate {
    color: var(--stamp-color);
    font-weight: 600;
  }

  &__month-bar {
    width: 100%;
    height: 6px;
    border-radius: 999px;
    background-color: #e3e9f1;
    overflow: hidden;
    margin-bottom: 10px;

    .dark-mode & {
      background-color: #3a3a3a;
    }
  }

  &__month-bar-fill {
    height: 100%;
    border-radius: 999px;
    background-color: var(--stamp-color);
    transition: width 0.25s ease;
  }

  &__weekdays {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 4px;
    margin-bottom: 4px;
  }

  &__weekday {
    text-align: center;
    font-size: 11px;
    font-weight: 600;
    color: #666;
    padding: 2px 0;

    .dark-mode & {
      color: #aaa;
    }

    &.is-sunday {
      color: #f44336;
    }

    &.is-saturday {
      color: #2196f3;
    }
  }

  &__grid {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 4px;
    width: 100%;
  }

  &__cell {
    min-width: 0;
    width: 100%;
    min-height: 48px;
    padding: 4px 2px;
    border-radius: 10px;
    border: 1px solid #e6ecf4;
    background-color: #fff;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    gap: 2px;
    cursor: pointer;
    color: #333;
    transition: border-color 0.15s ease, background-color 0.15s ease, transform 0.12s ease;

    .dark-mode & {
      background-color: #2c2c2c;
      border-color: #3f3f3f;
      color: #e0e0e0;
    }

    &:focus-visible {
      outline: 2px solid #4a90d9;
      outline-offset: 1px;
    }

    &:hover:not(:disabled):not(&--empty) {
      border-color: var(--stamp-color);
    }

    &.is-selected {
      box-shadow: 0 0 0 2px var(--stamp-color);
      border-color: var(--stamp-color);
    }

    &--empty {
      background-color: transparent;
      border-color: transparent;
      cursor: default;

      .dark-mode & {
        background-color: transparent;
        border-color: transparent;
      }
    }

    &--stamped {
      background-color: color-mix(in srgb, var(--stamp-color) 10%, #ffffff);
      border-color: color-mix(in srgb, var(--stamp-color) 35%, #e6ecf4);

      .dark-mode & {
        background-color: color-mix(in srgb, var(--stamp-color) 18%, #2c2c2c);
        border-color: color-mix(in srgb, var(--stamp-color) 45%, #3f3f3f);
      }
    }

    &--today-stamped {
      background-color: color-mix(in srgb, var(--stamp-color) 16%, #ffffff);
      border: 2px solid var(--stamp-color);

      .dark-mode & {
        background-color: color-mix(in srgb, var(--stamp-color) 26%, #2c2c2c);
        border: 2px solid var(--stamp-color);
      }
    }

    &--today-pending {
      background-color: color-mix(in srgb, var(--stamp-color) 6%, #ffffff);
      border: 2px dashed var(--stamp-color);

      .dark-mode & {
        background-color: color-mix(in srgb, var(--stamp-color) 12%, #2c2c2c);
        border: 2px dashed var(--stamp-color);
      }
    }

    &--missed {
      background-color: #ffffff;

      .dark-mode & {
        background-color: #2c2c2c;
      }
    }

    &--future {
      background-color: #f3f5f8;
      border-color: #eceff3;
      color: #a6afb9;
      opacity: 0.55;
      cursor: default;

      .dark-mode & {
        background-color: #202020;
        border-color: #313131;
        color: #666;
      }
    }

    &.is-sunday:not(&--future) .stamp-calendar__day-num {
      color: #e53935;
    }

    &.is-saturday:not(&--future) .stamp-calendar__day-num {
      color: #1e88e5;
    }
  }

  &__day-num {
    font-size: 11px;
    font-weight: 600;
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
  }

  &__mark {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    font-size: 14px;
    line-height: 1;

    .stamp-calendar__cell--stamped &,
    .stamp-calendar__cell--today-stamped & {
      color: var(--stamp-color);
      border: 1.5px solid var(--stamp-color);
      background-color: color-mix(in srgb, var(--stamp-color) 14%, transparent);
      transform: rotate(-6deg);
    }

    .stamp-calendar__cell--today-stamped & {
      background-color: var(--stamp-color);
      color: #fff;
    }
  }

  &__empty-slot {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    border: 1.5px dotted #cbd4df;

    .dark-mode & {
      border-color: #555;
    }
  }

  &__empty-note {
    margin: 10px 0 4px;
    text-align: center;
    font-size: 12px;
    color: #777;

    .dark-mode & {
      color: #9e9e9e;
    }
  }

  &__legend {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 8px 12px;
    margin-top: 10px;
    font-size: 11px;
    color: #666;

    .dark-mode & {
      color: #b0b0b0;
    }
  }

  &__legend-item {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  &__legend-swatch {
    width: 12px;
    height: 12px;
    border-radius: 4px;
    display: inline-block;

    &--stamped {
      background-color: var(--stamp-color);
    }

    &--today {
      border: 2px solid var(--stamp-color);
      background-color: color-mix(in srgb, var(--stamp-color) 16%, transparent);
    }

    &--missed {
      border: 1.5px dotted #9aa5b1;
      background-color: #fff;

      .dark-mode & {
        background-color: #2c2c2c;
        border-color: #666;
      }
    }

    &--future {
      background-color: #e4e8ee;
      opacity: 0.65;

      .dark-mode & {
        background-color: #333;
      }
    }
  }

  &__detail {
    margin-top: 10px;
    padding: 10px 12px;
    border-radius: 10px;
    background-color: #fff;
    border: 1px solid #dce5f0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;

    .dark-mode & {
      background-color: #2f2f2f;
      border-color: #444;
    }
  }

  &__detail-info {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    font-size: 12px;
  }

  &__detail-date {
    color: #222;
    font-variant-numeric: tabular-nums;

    .dark-mode & {
      color: #f0f0f0;
    }
  }

  &__detail-status {
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    background-color: #eef1f5;
    color: #666;

    .dark-mode & {
      background-color: #404040;
      color: #bbb;
    }

    &.is-recorded {
      background-color: color-mix(in srgb, var(--stamp-color) 16%, transparent);
      color: var(--stamp-color);
    }
  }

  &__detail-time {
    color: #666;
    font-size: 11px;
    font-variant-numeric: tabular-nums;

    .dark-mode & {
      color: #b0b0b0;
    }
  }

  &__detail-link.ui-btn {
    padding: 6px 10px;
    min-height: 36px;
    font-size: 12px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .stamp-calendar {
    &__month-bar-fill,
    &__cell,
    &__cat-pill,
    &__nav-btn {
      transition: none;
    }
  }
}

/* 320px〜380px幅で7列がはみ出さないようセル・余白・印影サイズを柔軟に調整 */
@media (max-width: 380px) {
  .stamp-calendar {
    padding: 8px 6px;

    &__month-title {
      font-size: 13px;
      min-width: 82px;
    }

    &__nav-btn {
      width: 32px;
      height: 32px;
    }

    &__weekdays,
    &__grid {
      gap: 2px;
    }

    &__cell {
      min-height: 44px;
      padding: 3px 1px;
      border-radius: 7px;
    }

    &__day-num {
      font-size: 10px;
    }

    &__mark {
      width: 20px;
      height: 20px;
      font-size: 12px;
    }

    &__empty-slot {
      width: 11px;
      height: 11px;
    }
  }
}
</style>
