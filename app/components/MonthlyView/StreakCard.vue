<script setup lang="ts">
/**
 * 連続記録カードコンポーネント
 * 月次画面のカレンダー下に折りたたみ式で配置し、連続利用サマリー・マイルストーン進捗・
 * 月間スタンプ帳（カテゴリ切替／過去月参照）・カテゴリ別連続記録テーブルを統合表示します。
 */
import StreakStampCalendar from '~/components/MonthlyView/StreakStampCalendar.vue'
import { useStreakStore } from '~/stores/streak'
import { useHealthDataStore } from '~/stores/healthData'
import { useItemsStore } from '~/stores/items'
import { useRoutinesStore } from '~/stores/routines'
import {
  STREAK_CATEGORIES,
  STREAK_MILESTONES,
  calculateStreak,
  type StreakCategoryId,
} from '~/utils/streak'

const props = defineProps<{ yearMonth: string }>()
const streakStore = useStreakStore()
const healthDataStore = useHealthDataStore()
const itemsStore = useItemsStore()
const routinesStore = useRoutinesStore()
const router = useRouter()
const { t } = useI18n()

const cardRef = ref<HTMLElement | null>(null)
const isOpen = ref(false)
const selectedCategory = ref<StreakCategoryId>('usage')
const displayYearMonth = ref(props.yearMonth)
const loadError = ref(false)

const hasLoadError = computed(() => loadError.value || Boolean(healthDataStore.error || itemsStore.error || streakStore.error))

const primaryCategories = STREAK_CATEGORIES.filter(category => category.group === 'primary')

const datesByCategory = computed<Record<StreakCategoryId, string[]>>(() => ({
  ...streakStore.recordDates,
  usage: streakStore.dailyActivities.map(activity => activity.date),
}))

const rows = computed(() => {
  return STREAK_CATEGORIES.map(category => ({
    ...category,
    ...calculateStreak(datesByCategory.value[category.id] ?? [], streakStore.today, displayYearMonth.value),
  }))
})

const primaryRows = computed(() => rows.value.slice(0, primaryCategories.length))
const detailRows = computed(() => rows.value.slice(primaryCategories.length))

const checkInStatus = computed(() => streakStore.checkInStatus)
const usageSummary = computed(() => checkInStatus.value.summary)
const usageMilestone = computed(() => checkInStatus.value.milestone)

/** 標準マイルストーン＋365日超の達成済み年次マイルストーン一覧 */
const milestoneBadges = computed(() => {
  const achieved = new Set(usageMilestone.value.achievedList)
  const list: number[] = [...STREAK_MILESTONES]
  for (const extra of usageMilestone.value.achievedList) {
    if (!list.includes(extra)) {
      list.push(extra)
    }
  }
  return list.map(days => ({
    days,
    achieved: achieved.has(days),
  }))
})

function handleDisclosureToggle(event: Event) {
  isOpen.value = (event.target as HTMLDetailsElement).open
}

function selectCategoryFromRow(categoryId: StreakCategoryId) {
  selectedCategory.value = categoryId
}

function goToDay(date: string) {
  void router.push(`/day/${date}`)
}

function replayDailyModal() {
  streakStore.openDailyModal('replay')
}

// 月次ページ自体の対象年月が切り替わった場合は、スタンプ帳およびカテゴリ別テーブルの表示月も同期する
watch(() => props.yearMonth, (nextYearMonth) => {
  displayYearMonth.value = nextYearMonth
})

async function handlePendingCalendarOpen() {
  const targetYearMonth = streakStore.pendingOpenCalendarYearMonth
  if (streakStore.pendingOpenCalendarSeq <= 0 || targetYearMonth !== props.yearMonth) {
    return
  }
  if (!streakStore.consumeOpenStampCalendarRequest(props.yearMonth)) {
    return
  }
  isOpen.value = true
  selectedCategory.value = 'usage'
  displayYearMonth.value = targetYearMonth
  await nextTick()
  const prefersReducedMotion = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  cardRef.value?.scrollIntoView({
    behavior: prefersReducedMotion ? 'auto' : 'smooth',
    block: 'start',
  })
}

watch(
  () => [streakStore.pendingOpenCalendarSeq, streakStore.pendingOpenCalendarYearMonth, props.yearMonth] as const,
  () => {
    void handlePendingCalendarOpen()
  },
)

async function loadRecords(force = false) {
  loadError.value = false
  try {
    await Promise.all([
      streakStore.refreshHistory(),
      healthDataStore.fetchHealthData({ force }),
      itemsStore.fetchItems({ force }),
      routinesStore.fetchAllRoutineLogs(),
    ])
  }
  catch {
    loadError.value = true
  }
}

onMounted(() => {
  void loadRecords()
  void handlePendingCalendarOpen()
})

async function retryRecords() {
  await loadRecords(true)
  await streakStore.checkIn()
}
</script>

<template>
  <section
    ref="cardRef"
    class="streak-card card"
  >
    <details
      class="streak-card__disclosure"
      :open="isOpen"
      @toggle="handleDisclosureToggle"
    >
      <summary class="streak-card__summary">
        <Icon
          name="mdi:fire"
          class="streak-card__fire"
          aria-hidden="true"
        />
        <h2>{{ t('連続記録') }}</h2>
        <span
          class="streak-card__current"
          :title="t('Tasket利用')"
        >
          {{ t('{count}日', { count: streakStore.usage.current }) }}
        </span>
        <Icon
          name="mdi:chevron-down"
          class="streak-card__chevron"
          aria-hidden="true"
        />
      </summary>

      <div class="streak-card__content">
        <p class="streak-card__hint">
          {{ t('今日の記録状況') }} · {{ streakStore.today }}
        </p>

        <!-- 利用サマリー4指標 -->
        <div class="streak-card__kpis">
          <div class="streak-card__kpi">
            <span class="streak-card__kpi-label">{{ t('現在の連続') }}</span>
            <strong class="streak-card__kpi-value">{{ t('{count}日', { count: usageSummary.current }) }}</strong>
          </div>
          <div class="streak-card__kpi">
            <span class="streak-card__kpi-label">{{ t('過去最長') }}</span>
            <strong class="streak-card__kpi-value">{{ t('{count}日', { count: usageSummary.longest }) }}</strong>
          </div>
          <div class="streak-card__kpi">
            <span class="streak-card__kpi-label">{{ t('今月の利用') }}</span>
            <strong class="streak-card__kpi-value">{{ t('{count}日', { count: usageSummary.monthCount }) }}</strong>
          </div>
          <div class="streak-card__kpi">
            <span class="streak-card__kpi-label">{{ t('累計利用') }}</span>
            <strong class="streak-card__kpi-value">{{ t('{count}日', { count: usageSummary.totalCount }) }}</strong>
          </div>
        </div>

        <!-- 次のマイルストーン進捗＆達成済みマイルストーンチップ -->
        <div class="streak-card__milestone">
          <div class="streak-card__milestone-head">
            <span>{{ t('次の目標: {target}日連続', { target: usageMilestone.nextTarget }) }}</span>
            <strong>{{ t('あと{days}日', { days: usageMilestone.daysRemaining }) }}</strong>
          </div>
          <div
            class="streak-card__progress-track"
            role="progressbar"
            :aria-valuenow="usageMilestone.progressPercent"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-label="t('次の目標: {target}日連続', { target: usageMilestone.nextTarget })"
          >
            <div
              class="streak-card__progress-fill"
              :style="{ width: `${usageMilestone.progressPercent}%` }"
            />
          </div>
          <div class="streak-card__milestone-chips">
            <span
              v-for="badge in milestoneBadges"
              :key="badge.days"
              class="streak-card__chip"
              :class="{ 'is-achieved': badge.achieved }"
              :aria-label="t(badge.achieved ? '{count}日達成済み' : '{count}日未達成', { count: badge.days })"
            >
              <Icon
                :name="badge.achieved ? 'mdi:trophy' : 'mdi:trophy-outline'"
                aria-hidden="true"
              />
              {{ t('{count}日', { count: badge.days }) }}
            </span>
          </div>
        </div>

        <!-- 月間ログインカレンダー（スタンプ帳） -->
        <StreakStampCalendar
          :year-month="displayYearMonth"
          :selected-category="selectedCategory"
          :dates-by-category="datesByCategory"
          :activities-by-date="streakStore.usageActivitiesByDate"
          :today="streakStore.today"
          @update:year-month="displayYearMonth = $event"
          @update:selected-category="selectedCategory = $event"
          @select-day="goToDay"
        />

        <!-- カテゴリ別連続記録テーブル（行クリックでスタンプ帳と連動） -->
        <div class="streak-card__table">
          <div class="streak-card__row streak-card__head">
            <span>{{ t('カテゴリ') }}</span>
            <span>{{ t('連続') }}</span>
            <span>
              <Icon
                name="mdi:trophy-outline"
                aria-hidden="true"
              />
              {{ t('最長') }}
            </span>
            <span :title="displayYearMonth">{{ t('この月') }}</span>
          </div>
          <button
            v-for="row in primaryRows"
            :key="row.id"
            type="button"
            class="streak-card__row streak-card__row--interactive"
            :class="{ 'is-selected': selectedCategory === row.id }"
            :aria-pressed="selectedCategory === row.id"
            :data-row-category="row.id"
            @click="selectCategoryFromRow(row.id)"
          >
            <span class="streak-card__cat-name">
              <Icon
                :name="row.icon"
                aria-hidden="true"
              />
              {{ t(row.label) }}
              <span
                v-if="row.recordedToday"
                class="streak-card__done"
                :aria-label="t('今日の記録済み')"
              >
                <Icon
                  name="mdi:check"
                  aria-hidden="true"
                />
              </span>
            </span>
            <strong>{{ t('{count}日', { count: row.current }) }}</strong>
            <span>{{ t('{count}日', { count: row.longest }) }}</span>
            <span data-testid="row-month-count">{{ t('{count}日', { count: row.monthCount }) }}</span>
          </button>
        </div>

        <details class="streak-card__details-group">
          <summary>{{ t('カテゴリ別の記録') }}</summary>
          <div class="streak-card__table">
            <button
              v-for="row in detailRows"
              :key="row.id"
              type="button"
              class="streak-card__row streak-card__row--interactive"
              :class="{ 'is-selected': selectedCategory === row.id }"
              :aria-pressed="selectedCategory === row.id"
              :data-row-category="row.id"
              @click="selectCategoryFromRow(row.id)"
            >
              <span class="streak-card__cat-name">
                <Icon
                  :name="row.icon"
                  aria-hidden="true"
                />
                {{ t(row.label) }}
                <span
                  v-if="row.recordedToday"
                  class="streak-card__done"
                  :aria-label="t('今日の記録済み')"
                >
                  <Icon
                    name="mdi:check"
                    aria-hidden="true"
                  />
                </span>
              </span>
              <strong>{{ t('{count}日', { count: row.current }) }}</strong>
              <span>{{ t('{count}日', { count: row.longest }) }}</span>
              <span data-testid="row-month-count">{{ t('{count}日', { count: row.monthCount }) }}</span>
            </button>
          </div>
        </details>

        <p class="streak-card__hint">
          {{ t('利用は日付変更線、記録は対象日で集計します。今日が未記録でも昨日までの連続は続きます。') }}
        </p>
        <p class="streak-card__hint">
          {{ t('健康は1項目以上、日課は1件以上の達成、TODO・収支・食事は保存した記録を数えます。') }}
        </p>
      </div>
    </details>

    <UiButton
      variant="secondary"
      icon
      class="streak-card__replay"
      :aria-label="t('利用通知を再表示')"
      :title="t('利用通知を再表示')"
      :disabled="!streakStore.usage.recordedToday"
      @click="replayDailyModal"
    >
      <Icon
        name="mdi:replay"
        aria-hidden="true"
      />
    </UiButton>

    <p
      v-if="hasLoadError"
      role="alert"
    >
      {{ t('連続記録を読み込めませんでした') }}
      <button
        class="btn btn-secondary btn-small"
        @click="retryRecords"
      >
        {{ t('再読み込み') }}
      </button>
    </p>
  </section>
</template>

<style lang="scss" scoped>
.streak-card {
  position: relative;
  padding: 0;
  margin-bottom: 16px;
  max-width: 100%;
  overflow-x: hidden;

  h2 {
    font-size: 16px;
    font-weight: 600;
    margin: 0;
  }

  &__summary {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 14px 64px 14px 14px;
    list-style: none;
    min-height: 52px;
    color: #666;

    &::-webkit-details-marker {
      display: none;
    }

    &:focus-visible {
      outline: 2px solid #4a90d9;
      outline-offset: -2px;
      border-radius: 12px;
    }
  }

  &__fire {
    font-size: 1.2rem;
    flex-shrink: 0;
    color: #4a90d9;
  }

  &__current {
    margin-left: auto;
    font-size: 0.85rem;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  &__chevron {
    flex-shrink: 0;
    transition: transform 0.15s ease;
  }

  &__disclosure[open] &__chevron {
    transform: rotate(180deg);
  }

  &__content {
    padding: 0 14px 14px;
  }

  &__replay.ui-btn {
    position: absolute;
    top: 4px;
    right: 8px;
    width: 44px;
    height: 44px;
    padding: 0;
    font-size: 1.1rem;
  }

  > p[role="alert"] {
    padding: 0 14px 14px;
  }

  &__kpis {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
    margin: 8px 0 10px;
  }

  &__kpi {
    background-color: #f5f7fa;
    border: 1px solid #e6ebf2;
    border-radius: 10px;
    padding: 8px 6px;
    text-align: center;
    display: flex;
    flex-direction: column;
    gap: 2px;

    .dark-mode & {
      background-color: #333;
      border-color: #444;
    }
  }

  &__kpi-label {
    font-size: 11px;
    color: #666;

    .dark-mode & {
      color: #b0b0b0;
    }
  }

  &__kpi-value {
    font-size: 15px;
    font-weight: 700;
    color: #222;
    font-variant-numeric: tabular-nums;

    .dark-mode & {
      color: #f0f0f0;
    }
  }

  &__milestone {
    background-color: #f5f7fa;
    border: 1px solid #e6ebf2;
    border-radius: 10px;
    padding: 10px 12px;
    margin-bottom: 12px;

    .dark-mode & {
      background-color: #333;
      border-color: #444;
    }
  }

  &__milestone-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
    color: #555;
    margin-bottom: 6px;

    strong {
      color: #4a90d9;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .dark-mode & {
      color: #d0d0d0;
    }
  }

  &__progress-track {
    width: 100%;
    height: 7px;
    border-radius: 999px;
    background-color: #e1e7ef;
    overflow: hidden;

    .dark-mode & {
      background-color: #4a4a4a;
    }
  }

  &__progress-fill {
    height: 100%;
    border-radius: 999px;
    background-color: #4a90d9;
    transition: width 0.25s ease;
  }

  &__milestone-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
  }

  &__chip {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    background-color: #eaeff5;
    color: #888;
    font-variant-numeric: tabular-nums;

    .dark-mode & {
      background-color: #3e3e3e;
      color: #8c8c8c;
    }

    &.is-achieved {
      background-color: rgba(245, 158, 11, 0.18);
      color: #b45309;

      .dark-mode & {
        background-color: rgba(245, 158, 11, 0.24);
        color: #fbbf24;
      }
    }
  }

  &__table {
    overflow-x: auto;
  }

  &__row {
    display: grid;
    grid-template-columns: minmax(120px, 1fr) repeat(3, minmax(46px, auto));
    gap: 8px;
    align-items: center;
    padding: 8px 6px;
    font-size: 0.9rem;
    width: 100%;
    text-align: left;

    > :not(:first-child) {
      text-align: right;
      font-variant-numeric: tabular-nums;
    }

    &--interactive {
      border: none;
      background: transparent;
      color: inherit;
      border-radius: 8px;
      cursor: pointer;
      min-height: 40px;
      transition: background-color 0.15s ease;

      &:hover {
        background-color: rgba(74, 144, 217, 0.08);
      }

      &:focus-visible {
        outline: 2px solid #4a90d9;
        outline-offset: -2px;
      }

      &.is-selected {
        background-color: rgba(74, 144, 217, 0.13);

        .dark-mode & {
          background-color: rgba(74, 144, 217, 0.22);
        }
      }
    }
  }

  &__cat-name {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }

  &__head,
  &__hint {
    font-size: 12px;
    color: #666;
  }

  &__hint {
    margin: 8px 0;
  }

  &__done {
    color: #4caf50;
    display: inline-flex;
    align-items: center;
  }

  summary {
    cursor: pointer;
  }

  &__details-group summary {
    padding: 8px 0;
    font-size: 13px;
    font-weight: 500;
  }

  .dark-mode &__summary,
  .dark-mode &__head,
  .dark-mode &__hint {
    color: #b0b0b0;
  }

  @media (prefers-reduced-motion: reduce) {
    &__chevron,
    &__progress-fill,
    &__row--interactive {
      transition: none;
    }
  }

  @media (max-width: 600px) {
    h2 {
      font-size: 14px;
    }

    &__kpis {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  @media (max-width: 380px) {
    &__content {
      padding: 0 8px 12px;
    }

    &__row {
      grid-template-columns: minmax(105px, 1fr) repeat(3, minmax(42px, auto));
      gap: 4px;
      font-size: 0.82rem;
    }
  }
}
</style>
