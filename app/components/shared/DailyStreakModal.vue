<script setup lang="ts">
/**
 * デイリーチェックインモーダルコンポーネント
 * 当日初回利用時・再表示時に、スタンプ押印アニメーションとともに
 * 連続利用日数・過去最長・今月／累計利用日数・次マイルストーン進捗を表示します。
 */
import dayjs from 'dayjs'
import { useStreakStore } from '~/stores/streak'
import { useSettingsStore } from '~/stores/settings'

const props = defineProps<{ show: boolean }>()

const streakStore = useStreakStore()
const settingsStore = useSettingsStore()
const router = useRouter()
const { t, locale } = useI18n()

// 表示開始・再表示のたびにアニメーションを1回だけ確実に再生するためのキー
const animationKey = ref(0)

const status = computed(() => streakStore.checkInStatus)
const summary = computed(() => status.value.summary)
const milestone = computed(() => status.value.milestone)

/** モーダルタイトル */
const title = computed(() => {
  const reached = milestone.value.reached
  if (reached === 7) return t('1週間達成！')
  if (reached !== null) return t('{count}日連続達成！', { count: reached })
  if (status.value.surpassedPastStreak) return t('過去最長を更新！')
  if (status.value.tone === 'first') return t('今日から連続記録スタート！')
  if (status.value.tone === 'restarted') return t('おかえりなさい！')
  return t('{count}日連続！', { count: summary.value.current })
})

/** スタンプのビジュアルテーマ種別 */
const stampTheme = computed<'celebration' | 'restart' | 'primary'>(() => {
  if (status.value.hasSpecialCelebration) return 'celebration'
  if (status.value.tone === 'restarted') return 'restart'
  return 'primary'
})

/** スタンプ中央に表示するMDIアイコン */
const stampIcon = computed(() => {
  if (milestone.value.reached !== null) return 'mdi:trophy'
  if (status.value.surpassedPastStreak) return 'mdi:crown'
  if (status.value.tone === 'first') return 'mdi:flag-variant'
  if (status.value.tone === 'restarted') return 'mdi:sprout'
  return 'mdi:fire'
})

/** 状況に応じた前向きなメッセージ */
const primaryMessage = computed(() => {
  if (milestone.value.reached !== null) {
    return t('素晴らしい継続力です！次の目標に向けて一歩ずつ続けましょう')
  }
  if (status.value.surpassedPastStreak) {
    return t('これまでの最高記録を上回りました！この調子で記録を伸ばしましょう')
  }
  if (status.value.tone === 'first') {
    return t('最初のチェックインが完了しました。毎日の記録を楽しんで続けましょう')
  }
  if (status.value.tone === 'restarted') {
    return t('これまでの実績（最長{longest}日・累計{total}日）は残っています。また今日から始めましょう', {
      longest: summary.value.longest,
      total: summary.value.totalCount,
    })
  }
  return t('今日もTasketを開きました')
})

const secondaryMessage = computed(() => {
  if (status.value.tone === 'continuing' && !status.value.hasSpecialCelebration) {
    return t('この調子で毎日の記録を続けましょう')
  }
  return ''
})

/** ロケールに応じた実効日付の表示 */
const formattedToday = computed(() => {
  const d = dayjs(streakStore.today)
  if (!d.isValid()) return streakStore.today
  if (locale.value === 'en') {
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(d.toDate())
  }
  return d.format('YYYY年M月D日')
})

/** スタンプ印影内に表示する短い日付（MM/DD） */
const stampShortDate = computed(() => {
  const d = dayjs(streakStore.today)
  return d.isValid() ? d.format('MM/DD') : streakStore.today.slice(5).replace('-', '/')
})

/** 特別演出時にスタンプ背面から広がる光粒の角度（8方向） */
const sparkleAngles = [0, 45, 90, 135, 180, 225, 270, 315]

function close() {
  streakStore.closeDailyModal()
}

async function openStampCalendar() {
  const targetYearMonth = streakStore.today.slice(0, 7)
  streakStore.requestOpenStampCalendar(targetYearMonth)
  close()
  try {
    await router.push(`/month/${targetYearMonth}`)
  }
  catch {
    streakStore.consumeOpenStampCalendarRequest(targetYearMonth)
  }
}

/** 演出中であっても Escape キーで即座に閉じられるようにする */
function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.show) {
    close()
  }
}

watch(
  () => [props.show, streakStore.modalOpenSeq] as const,
  ([visible], prev) => {
    const wasVisible = prev?.[0] ?? false
    if (visible && (!wasVisible || prev?.[1] !== streakStore.modalOpenSeq)) {
      animationKey.value += 1
    }
  },
  { immediate: true },
)

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <UiModal
    :show="show"
    :title="title"
    :dark="settingsStore.darkMode"
    @close="close"
  >
    <div
      class="daily-streak"
      :class="[`daily-streak--${stampTheme}`]"
      role="status"
      aria-live="polite"
    >
      <!-- 日付・ステータスチップ行 -->
      <div class="daily-streak__meta">
        <span class="daily-streak__date-chip">
          <Icon
            name="mdi:calendar-today"
            aria-hidden="true"
          />
          {{ formattedToday }}
        </span>
        <span
          v-if="milestone.reached !== null"
          class="daily-streak__badge daily-streak__badge--gold"
          data-testid="milestone-badge"
        >
          <Icon
            name="mdi:trophy"
            aria-hidden="true"
          />
          {{ t('{count}日達成マイルストーン', { count: milestone.reached }) }}
        </span>
        <span
          v-if="status.surpassedPastStreak"
          class="daily-streak__badge daily-streak__badge--gold"
          data-testid="surpassed-record-badge"
        >
          <Icon
            name="mdi:crown"
            aria-hidden="true"
          />
          {{ t('過去の最長記録を突破！') }}
        </span>
        <span
          v-else-if="status.isNewRecord"
          class="daily-streak__badge daily-streak__badge--record"
          data-testid="new-record-badge"
        >
          <Icon
            name="mdi:star-four-points"
            aria-hidden="true"
          />
          {{ t('自己ベスト更新') }}
        </span>
        <span
          v-if="status.tone === 'restarted'"
          class="daily-streak__badge daily-streak__badge--restart"
          data-testid="restart-badge"
        >
          <Icon
            name="mdi:sprout"
            aria-hidden="true"
          />
          {{ t('今日から再スタート') }}
        </span>
      </div>

      <!-- スタンプ押印ステージ -->
      <div
        :key="animationKey"
        class="daily-streak__stage"
      >
        <!-- インク衝撃波リング -->
        <span
          class="daily-streak__ring"
          aria-hidden="true"
        />

        <!-- 特別演出時のみ表示する控えめな祝福パーティクル -->
        <div
          v-if="status.hasSpecialCelebration"
          class="daily-streak__sparkles"
          data-testid="special-celebration"
          aria-hidden="true"
        >
          <span
            v-for="angle in sparkleAngles"
            :key="angle"
            class="daily-streak__sparkle"
            :style="{ '--angle': `${angle}deg` }"
          />
        </div>

        <!-- モダンな二重円スタンプ印 -->
        <div
          class="daily-streak__stamp"
          data-testid="checkin-stamp"
          aria-hidden="true"
        >
          <svg
            class="daily-streak__stamp-frame"
            viewBox="0 0 120 120"
            fill="none"
          >
            <circle
              cx="60"
              cy="60"
              r="54"
              stroke="currentColor"
              stroke-width="3"
            />
            <circle
              cx="60"
              cy="60"
              r="46"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-dasharray="4 3"
              opacity="0.75"
            />
          </svg>
          <div class="daily-streak__stamp-inner">
            <span class="daily-streak__stamp-label">CHECKED IN</span>
            <Icon
              :name="stampIcon"
              class="daily-streak__stamp-icon"
            />
            <span class="daily-streak__stamp-date">{{ stampShortDate }}</span>
          </div>
        </div>
      </div>

      <!-- 連続日数ヒーロー表示＆メッセージ -->
      <div class="daily-streak__hero">
        <p class="daily-streak__count">
          <strong>{{ summary.current }}</strong>
          <span>{{ t('日連続') }}</span>
        </p>
        <p class="daily-streak__message">
          {{ primaryMessage }}
        </p>
        <p
          v-if="secondaryMessage"
          class="daily-streak__submessage"
        >
          {{ secondaryMessage }}
        </p>
      </div>

      <!-- 4指標サマリーグリッド -->
      <div class="daily-streak__stats">
        <div class="daily-streak__stat">
          <span class="daily-streak__stat-label">{{ t('現在の連続') }}</span>
          <strong class="daily-streak__stat-value">{{ t('{count}日', { count: summary.current }) }}</strong>
        </div>
        <div
          class="daily-streak__stat"
          :class="{ 'daily-streak__stat--highlight': status.isNewRecord }"
        >
          <span class="daily-streak__stat-label">{{ t('過去最長') }}</span>
          <strong class="daily-streak__stat-value">{{ t('{count}日', { count: summary.longest }) }}</strong>
        </div>
        <div class="daily-streak__stat">
          <span class="daily-streak__stat-label">{{ t('今月の利用') }}</span>
          <strong class="daily-streak__stat-value">{{ t('{count}日', { count: summary.monthCount }) }}</strong>
        </div>
        <div class="daily-streak__stat">
          <span class="daily-streak__stat-label">{{ t('累計利用') }}</span>
          <strong class="daily-streak__stat-value">{{ t('{count}日', { count: summary.totalCount }) }}</strong>
        </div>
      </div>

      <!-- 次のマイルストーン進捗 -->
      <div class="daily-streak__milestone">
        <div class="daily-streak__milestone-header">
          <span>{{ t('次の目標: {target}日連続', { target: milestone.nextTarget }) }}</span>
          <strong>{{ t('あと{days}日', { days: milestone.daysRemaining }) }}</strong>
        </div>
        <div
          class="daily-streak__progress-track"
          role="progressbar"
          :aria-valuenow="milestone.progressPercent"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-label="t('次の目標: {target}日連続', { target: milestone.nextTarget })"
        >
          <div
            class="daily-streak__progress-fill"
            :style="{ width: `${milestone.progressPercent}%` }"
          />
        </div>
        <div class="daily-streak__milestone-foot">
          <span>{{ summary.current }} / {{ t('{count}日', { count: milestone.nextTarget }) }}</span>
          <span>{{ milestone.progressPercent }}%</span>
        </div>
      </div>

      <!-- 直近7日間のミニスタンプ帯 -->
      <div
        class="daily-streak__week"
        :aria-label="t('直近7日間の利用')"
      >
        <div
          v-for="day in summary.recentDays"
          :key="day.date"
          class="daily-streak__week-day"
          :class="{
            'is-recorded': day.recorded,
            'is-today': day.date === streakStore.today,
          }"
          :title="day.date"
        >
          <span
            class="daily-streak__week-dot"
            :aria-label="t(day.recorded ? '利用済み' : '未利用')"
          >
            <Icon
              :name="day.recorded ? 'mdi:check' : 'mdi:minus'"
              aria-hidden="true"
            />
          </span>
          <small>{{ day.date.slice(5).replace('-', '/') }}</small>
        </div>
      </div>
    </div>

    <template #footer>
      <UiButton
        variant="secondary"
        data-testid="open-stamp-calendar-btn"
        @click="openStampCalendar"
      >
        <Icon
          name="mdi:calendar-check"
          aria-hidden="true"
        />
        {{ t('スタンプ帳を見る') }}
      </UiButton>
      <UiButton
        variant="primary"
        @click="close"
      >
        {{ t('閉じる') }}
      </UiButton>
    </template>
  </UiModal>
</template>

<style lang="scss" scoped>
.daily-streak {
  --stamp-accent: #4a90d9;
  --stamp-bg: rgba(74, 144, 217, 0.1);
  --stamp-ring: rgba(74, 144, 217, 0.35);

  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 10px;

  &--celebration {
    --stamp-accent: #e08e0b;
    --stamp-bg: rgba(245, 158, 11, 0.14);
    --stamp-ring: rgba(245, 158, 11, 0.45);
  }

  &--restart {
    --stamp-accent: #3d9a44;
    --stamp-bg: rgba(76, 175, 80, 0.12);
    --stamp-ring: rgba(76, 175, 80, 0.4);
  }

  &__meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }

  &__date-chip,
  &__badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    line-height: 1.4;
  }

  &__date-chip {
    background-color: #f0f4f8;
    color: #555;

    .dark-mode & {
      background-color: #363636;
      color: #cfcfcf;
    }
  }

  &__badge {
    &--gold {
      background-color: rgba(245, 158, 11, 0.18);
      color: #b45309;

      .dark-mode & {
        background-color: rgba(245, 158, 11, 0.25);
        color: #fbbf24;
      }
    }

    &--record {
      background-color: rgba(74, 144, 217, 0.15);
      color: #2f6db5;

      .dark-mode & {
        background-color: rgba(74, 144, 217, 0.24);
        color: #8cc2ff;
      }
    }

    &--restart {
      background-color: rgba(76, 175, 80, 0.16);
      color: #2e7d32;

      .dark-mode & {
        background-color: rgba(76, 175, 80, 0.24);
        color: #81c784;
      }
    }
  }

  &__stage {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    height: 120px;
    margin: 0;
  }

  &__ring {
    position: absolute;
    width: 110px;
    height: 110px;
    border-radius: 50%;
    border: 2px solid var(--stamp-ring);
    opacity: 0;
    pointer-events: none;
    animation: stamp-ring 480ms cubic-bezier(0.22, 1, 0.36, 1) 260ms forwards;
  }

  &__sparkles {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  &__sparkle {
    position: absolute;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background-color: var(--stamp-accent);
    opacity: 0;
    transform: rotate(var(--angle)) translateY(0) scale(0.4);
    animation: sparkle-burst 720ms cubic-bezier(0.16, 1, 0.3, 1) 280ms forwards;

    &:nth-child(even) {
      width: 5px;
      height: 5px;
      background-color: #4a90d9;
    }
  }

  &__stamp {
    position: relative;
    width: 112px;
    height: 112px;
    border-radius: 50%;
    background-color: var(--stamp-bg);
    color: var(--stamp-accent);
    display: flex;
    align-items: center;
    justify-content: center;
    will-change: transform, opacity;
    transform: rotate(-8deg);
    animation: stamp-press 540ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
  }

  &__stamp-frame {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }

  &__stamp-inner {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    z-index: 1;
  }

  &__stamp-label {
    font-size: 7.5px;
    font-weight: 700;
    letter-spacing: 0.05em;
    opacity: 0.9;
  }

  &__stamp-icon {
    font-size: 32px;
    line-height: 1;
  }

  &__stamp-date {
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.04em;
  }

  &__hero {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  &__count {
    display: flex;
    align-items: baseline;
    justify-content: center;
    gap: 4px;
    margin: 0;

    strong {
      font-size: 2rem;
      line-height: 1.1;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      color: var(--stamp-accent);
    }

    span {
      font-size: 0.95rem;
      font-weight: 600;
      color: #555;

      .dark-mode & {
        color: #ccc;
      }
    }
  }

  &__message {
    margin: 0;
    font-size: 14px;
    font-weight: 500;
    color: #333;
    line-height: 1.5;

    .dark-mode & {
      color: #e6e6e6;
    }
  }

  &__submessage {
    margin: 0;
    font-size: 13px;
    color: #666;

    .dark-mode & {
      color: #b0b0b0;
    }
  }

  &__stats {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  &__stat {
    background-color: #f5f7fa;
    border: 1px solid #e6ebf2;
    border-radius: 10px;
    padding: 10px 8px;
    display: flex;
    flex-direction: column;
    gap: 2px;

    .dark-mode & {
      background-color: #333;
      border-color: #444;
    }

    &--highlight {
      border-color: var(--stamp-accent);
      background-color: var(--stamp-bg);
    }
  }

  &__stat-label {
    font-size: 11px;
    color: #666;

    .dark-mode & {
      color: #b0b0b0;
    }
  }

  &__stat-value {
    font-size: 16px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: #222;

    .dark-mode & {
      color: #f0f0f0;
    }
  }

  &__milestone {
    background-color: #f5f7fa;
    border: 1px solid #e6ebf2;
    border-radius: 10px;
    padding: 10px 12px;
    text-align: left;

    .dark-mode & {
      background-color: #333;
      border-color: #444;
    }
  }

  &__milestone-header,
  &__milestone-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
  }

  &__milestone-header {
    margin-bottom: 6px;
    color: #444;

    .dark-mode & {
      color: #ddd;
    }

    strong {
      color: var(--stamp-accent);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
  }

  &__progress-track {
    width: 100%;
    height: 8px;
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
    background-color: var(--stamp-accent);
    transition: width 480ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  &__milestone-foot {
    margin-top: 6px;
    font-size: 11px;
    color: #666;
    font-variant-numeric: tabular-nums;

    .dark-mode & {
      color: #b0b0b0;
    }
  }

  &__week {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 4px;
    padding-top: 2px;
  }

  &__week-day {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    min-width: 0;

    small {
      font-size: 10px;
      color: #777;
      font-variant-numeric: tabular-nums;

      .dark-mode & {
        color: #aaa;
      }
    }

    &.is-today small {
      font-weight: 700;
      color: var(--stamp-accent);
    }
  }

  &__week-dot {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 15px;
    background-color: #eef1f5;
    color: #9aa4b2;
    border: 1.5px solid transparent;

    .dark-mode & {
      background-color: #383838;
      color: #777;
    }

    .is-recorded & {
      background-color: var(--stamp-bg);
      color: var(--stamp-accent);
      border-color: var(--stamp-accent);
    }

    .is-today.is-recorded & {
      background-color: var(--stamp-accent);
      color: #fff;
      animation: mini-stamp-pop 340ms cubic-bezier(0.22, 1, 0.36, 1) 340ms backwards;
    }
  }
}

@keyframes stamp-press {
  0% {
    opacity: 0;
    transform: scale(1.85) rotate(-18deg) translateY(-14px);
  }
  55% {
    opacity: 1;
    transform: scale(0.92) rotate(-6deg) translateY(2px);
  }
  76% {
    transform: scale(1.04) rotate(-9deg) translateY(0);
  }
  100% {
    opacity: 1;
    transform: scale(1) rotate(-8deg) translateY(0);
  }
}

@keyframes stamp-ring {
  0% {
    opacity: 0.6;
    transform: scale(0.85);
  }
  100% {
    opacity: 0;
    transform: scale(1.48);
  }
}

@keyframes sparkle-burst {
  0% {
    opacity: 0;
    transform: rotate(var(--angle)) translateY(0) scale(0.4);
  }
  25% {
    opacity: 0.95;
  }
  100% {
    opacity: 0;
    transform: rotate(var(--angle)) translateY(-66px) scale(0.2);
  }
}

@keyframes mini-stamp-pop {
  0% {
    opacity: 0.3;
    transform: scale(1.55);
  }
  65% {
    opacity: 1;
    transform: scale(0.9);
  }
  100% {
    opacity: 1;
    transform: scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .daily-streak {
    &__stamp {
      animation: none;
      opacity: 1;
      transform: rotate(-8deg);
    }

    &__ring,
    &__sparkles {
      display: none;
    }

    &__progress-fill {
      transition: none;
    }

    &__week-dot {
      animation: none !important;
    }
  }
}

@media (max-width: 380px) {
  .daily-streak {
    gap: 12px;

    &__stage {
      height: 118px;
    }

    &__stamp {
      width: 104px;
      height: 104px;
    }

    &__stamp-icon {
      font-size: 32px;
    }

    &__count strong {
      font-size: 1.75rem;
    }

    &__week-dot {
      width: 24px;
      height: 24px;
      font-size: 13px;
    }
  }
}
</style>
