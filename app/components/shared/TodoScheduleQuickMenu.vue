<script setup lang="ts">
/**
 * TODO カードからの簡易予定割当・解除メニュー
 * - 「今日」「明日」（日付のみ）、「日付を選択」、「日付と時刻を指定」、「予定を解除」を提供
 * - 完了済み（実行日時なし）の予定解除では完了日時の明示確定を必須化
 * - 未完了（手動実行日時あり）の予定解除では暗黙消去を行わず明示確認を必須化
 * - 食事ログ付き TODO の予定解除はブロックし、暗黙に削除しない
 */
import type { CompletedAtConfirmation, ExecutedAtClearConfirmation, Item, TodoScheduleIntent } from '~/types/item'
import { useItemsStore } from '~/stores/items'
import { useSettingsStore } from '~/stores/settings'
import { useEffectiveToday } from '~/composables/useEffectiveToday'
import { formatDate, formatDateTime, formatDisplayDate, formatTime, getEffectiveDateForTime } from '~/utils/dateHelpers'
import {
  buildScheduledDateTimeExplicit,
  createCompletedAtConfirmation,
  createExecutedAtClearConfirmation,
  hasMealLog,
  ItemScheduleError,
  ItemScheduleTransitionError,
  planScheduleTransition,
} from '~/utils/itemSchedule'

const props = defineProps<{
  show: boolean
  item: Item
}>()

const emit = defineEmits<{
  close: []
}>()

const { t } = useI18n()
const itemsStore = useItemsStore()
const settingsStore = useSettingsStore()
const { effectiveToday, effectiveTomorrow } = useEffectiveToday()

type ActivePanel = 'menu' | 'pick-date' | 'pick-datetime' | 'confirm-completed-at' | 'confirm-clear-executed'

const activePanel = ref<ActivePanel>('menu')
const selectedDate = ref('')
const selectedTime = ref('12:00')
const completedDate = ref('')
const completedTime = ref('')
const existingExecutedAtLabel = ref('')
const pendingCompletedAtConfirmation = ref<CompletedAtConfirmation | null>(null)
const pendingClearConfirmation = ref<ExecutedAtClearConfirmation | null>(null)
const errorMessage = ref('')
const isSubmitting = ref(false)

const currentItem = computed(() =>
  itemsStore.items.find(entry => entry.id === props.item.id) ?? props.item,
)

const hasMeal = computed(() => hasMealLog(currentItem.value))

const datetimeEffectiveDateNotice = computed(() => {
  if (!selectedDate.value || !selectedTime.value || settingsStore.dateChangeLine <= 0) return ''
  const [hours = 0] = selectedTime.value.split(':').map(Number)
  if (hours < settingsStore.dateChangeLine) {
    const dt = buildScheduledDateTimeExplicit(selectedDate.value, selectedTime.value)
    const effective = getEffectiveDateForTime(dt, settingsStore.dateChangeLine)
    return t('日付変更線設定により {date} の予定として扱われます', { date: formatDisplayDate(effective) })
  }
  return ''
})

watch(() => props.show, (open) => {
  if (!open) return
  activePanel.value = 'menu'
  errorMessage.value = ''
  pendingCompletedAtConfirmation.value = null
  pendingClearConfirmation.value = null
  const target = currentItem.value
  if (target.schedule_mode === 'date') {
    selectedDate.value = target.scheduled_date
    selectedTime.value = '12:00'
  }
  else if (target.schedule_mode === 'datetime') {
    selectedDate.value = formatDate(target.scheduled_at)
    selectedTime.value = formatTime(target.scheduled_at)
  }
  else {
    selectedDate.value = effectiveToday.value
    selectedTime.value = '12:00'
  }
}, { immediate: true })

function openDatePicker() {
  errorMessage.value = ''
  if (!selectedDate.value) selectedDate.value = effectiveToday.value
  activePanel.value = 'pick-date'
}

function openDateTimePicker() {
  errorMessage.value = ''
  if (!selectedDate.value) selectedDate.value = effectiveToday.value
  if (!selectedTime.value) selectedTime.value = '12:00'
  activePanel.value = 'pick-datetime'
}

function prefillCompletedAt(reference: Date) {
  completedDate.value = formatDate(reference)
  completedTime.value = formatTime(reference)
}

async function executeTransition(intent: TodoScheduleIntent) {
  errorMessage.value = ''
  isSubmitting.value = true
  try {
    await itemsStore.updateTodoSchedule(currentItem.value.id, intent)
    emit('close')
  }
  catch (error) {
    if (error instanceof ItemScheduleTransitionError) {
      if (error.code === 'NEEDS_COMPLETED_AT') {
        const latest = error.latestItem ?? currentItem.value
        pendingClearConfirmation.value = null
        pendingCompletedAtConfirmation.value = createCompletedAtConfirmation(latest.executed_at, latest.is_completed)
        prefillCompletedAt(error.suggestedExecutedAt ?? new Date())
        activePanel.value = 'confirm-completed-at'
        errorMessage.value = t(error.i18nKey)
        return
      }
      if (error.code === 'NEEDS_CLEAR_EXECUTED_AT_CONFIRMATION') {
        const latest = error.latestItem ?? currentItem.value
        const targetExecutedAt = error.existingExecutedAt ?? latest.executed_at
        pendingCompletedAtConfirmation.value = null
        if (targetExecutedAt) {
          existingExecutedAtLabel.value = formatDateTime(targetExecutedAt)
          pendingClearConfirmation.value = createExecutedAtClearConfirmation(targetExecutedAt, latest.is_completed)
        }
        else {
          existingExecutedAtLabel.value = ''
          pendingClearConfirmation.value = null
        }
        activePanel.value = 'confirm-clear-executed'
        errorMessage.value = t(error.i18nKey)
        return
      }
      if (error.code === 'CONCURRENT_STATE_CHANGED') {
        pendingCompletedAtConfirmation.value = null
        pendingClearConfirmation.value = null
        activePanel.value = 'menu'
        errorMessage.value = t(error.i18nKey)
        return
      }
      errorMessage.value = t(error.i18nKey)
      return
    }
    if (error instanceof ItemScheduleError) {
      errorMessage.value = t(error.i18nKey)
      return
    }
    errorMessage.value = error instanceof Error ? error.message : t('予定の変更に失敗しました')
  }
  finally {
    isSubmitting.value = false
  }
}

async function handleSetToday() {
  await executeTransition({ schedule_mode: 'date', scheduled_date: effectiveToday.value })
}

async function handleSetTomorrow() {
  await executeTransition({ schedule_mode: 'date', scheduled_date: effectiveTomorrow.value })
}

async function handleApplyDate() {
  if (!selectedDate.value) return
  await executeTransition({ schedule_mode: 'date', scheduled_date: selectedDate.value })
}

async function handleApplyDateTime() {
  if (!selectedDate.value || !selectedTime.value) return
  const scheduledAt = buildScheduledDateTimeExplicit(selectedDate.value, selectedTime.value)
  await executeTransition({ schedule_mode: 'datetime', scheduled_at: scheduledAt })
}

async function handleClearScheduleRequest() {
  errorMessage.value = ''
  const plan = planScheduleTransition(currentItem.value, { schedule_mode: 'none' })
  if (plan.status === 'blocked') {
    errorMessage.value = t(plan.i18nKey)
    return
  }
  if (plan.status === 'needs_completed_at') {
    pendingClearConfirmation.value = null
    pendingCompletedAtConfirmation.value = createCompletedAtConfirmation(
      plan.latestItem.executed_at,
      plan.latestItem.is_completed,
    )
    prefillCompletedAt(plan.suggestedExecutedAt)
    activePanel.value = 'confirm-completed-at'
    return
  }
  if (plan.status === 'needs_clear_executed_at_confirmation') {
    pendingCompletedAtConfirmation.value = null
    existingExecutedAtLabel.value = formatDateTime(plan.existingExecutedAt)
    pendingClearConfirmation.value = createExecutedAtClearConfirmation(
      plan.existingExecutedAt,
      plan.latestItem.is_completed,
    )
    activePanel.value = 'confirm-clear-executed'
    return
  }
  await executeTransition({ schedule_mode: 'none' })
}

async function handleConfirmCompletedAtAndClear() {
  if (!completedDate.value || !completedTime.value) {
    errorMessage.value = t('完了日時を指定してください')
    return
  }
  if (!pendingCompletedAtConfirmation.value) {
    activePanel.value = 'menu'
    return
  }
  const completedAt = buildScheduledDateTimeExplicit(completedDate.value, completedTime.value)
  await executeTransition({
    schedule_mode: 'none',
    completedAt,
    completedAtConfirmation: pendingCompletedAtConfirmation.value,
  })
}

async function handleConfirmClearExecutedAt() {
  if (!pendingClearConfirmation.value) {
    activePanel.value = 'menu'
    return
  }
  await executeTransition({
    schedule_mode: 'none',
    clearExecutedAtConfirmation: pendingClearConfirmation.value,
  })
}

function handleBackToMenu() {
  errorMessage.value = ''
  pendingCompletedAtConfirmation.value = null
  pendingClearConfirmation.value = null
  activePanel.value = 'menu'
}
</script>

<template>
  <UiModal
    :show="show"
    :dark="settingsStore.darkMode"
    :title="$t('予定を設定')"
    @close="emit('close')"
  >
    <div class="quick-schedule">
      <p class="target-title">
        {{ currentItem.title }}
      </p>

      <p
        v-if="errorMessage"
        class="error-banner"
        role="alert"
      >
        <Icon name="mdi:alert-circle-outline" />
        <span>{{ errorMessage }}</span>
      </p>

      <!-- メインアクションメニュー -->
      <div
        v-if="activePanel === 'menu'"
        class="menu-actions"
      >
        <button
          type="button"
          class="action-row"
          :disabled="isSubmitting"
          @click="handleSetToday"
        >
          <Icon name="mdi:calendar-today" />
          <span class="action-label">{{ $t('今日') }}</span>
          <span class="action-sub">{{ formatDisplayDate(effectiveToday) }}（{{ $t('日付のみ') }}）</span>
        </button>

        <button
          type="button"
          class="action-row"
          :disabled="isSubmitting"
          @click="handleSetTomorrow"
        >
          <Icon name="mdi:calendar-arrow-right" />
          <span class="action-label">{{ $t('明日') }}</span>
          <span class="action-sub">{{ formatDisplayDate(effectiveTomorrow) }}（{{ $t('日付のみ') }}）</span>
        </button>

        <button
          type="button"
          class="action-row"
          :disabled="isSubmitting"
          @click="openDatePicker"
        >
          <Icon name="mdi:calendar-blank-outline" />
          <span class="action-label">{{ $t('日付を選択') }}</span>
          <Icon
            name="mdi:chevron-right"
            class="chevron"
          />
        </button>

        <button
          type="button"
          class="action-row"
          :disabled="isSubmitting"
          @click="openDateTimePicker"
        >
          <Icon name="mdi:calendar-clock" />
          <span class="action-label">{{ $t('日付と時刻を指定') }}</span>
          <Icon
            name="mdi:chevron-right"
            class="chevron"
          />
        </button>

        <template v-if="currentItem.schedule_mode !== 'none'">
          <button
            type="button"
            class="action-row danger"
            :disabled="isSubmitting || hasMeal"
            @click="handleClearScheduleRequest"
          >
            <Icon name="mdi:calendar-remove-outline" />
            <span class="action-label">{{ $t('予定を解除') }}</span>
          </button>
          <p
            v-if="hasMeal"
            class="meal-guard-note"
          >
            <Icon name="mdi:information-outline" />
            <span>{{ $t('食事ログ付きTODOは予定を解除できません。先に食事ログを削除してください') }}</span>
          </p>
        </template>
      </div>

      <!-- 日付のみ選択 -->
      <div
        v-else-if="activePanel === 'pick-date'"
        class="sub-panel"
      >
        <div class="form-group">
          <label for="quick-date-input">{{ $t('日付') }}</label>
          <UiInput
            id="quick-date-input"
            v-model="selectedDate"
            type="date"
          />
        </div>
        <div class="panel-actions">
          <UiButton
            variant="secondary"
            :disabled="isSubmitting"
            @click="handleBackToMenu"
          >
            {{ $t('戻る') }}
          </UiButton>
          <UiButton
            variant="primary"
            :disabled="isSubmitting || !selectedDate"
            @click="handleApplyDate"
          >
            {{ $t('適用') }}
          </UiButton>
        </div>
      </div>

      <!-- 日付と時刻を指定 -->
      <div
        v-else-if="activePanel === 'pick-datetime'"
        class="sub-panel"
      >
        <div class="form-row">
          <div class="form-group">
            <label for="quick-datetime-date">{{ $t('日付') }}</label>
            <UiInput
              id="quick-datetime-date"
              v-model="selectedDate"
              type="date"
            />
          </div>
          <div class="form-group">
            <label for="quick-datetime-time">{{ $t('予定時刻') }}</label>
            <UiInput
              id="quick-datetime-time"
              v-model="selectedTime"
              type="time"
            />
          </div>
        </div>
        <p
          v-if="datetimeEffectiveDateNotice"
          class="info-note"
        >
          <Icon name="mdi:information-outline" />
          <span>{{ datetimeEffectiveDateNotice }}</span>
        </p>
        <div class="panel-actions">
          <UiButton
            variant="secondary"
            :disabled="isSubmitting"
            @click="handleBackToMenu"
          >
            {{ $t('戻る') }}
          </UiButton>
          <UiButton
            variant="primary"
            :disabled="isSubmitting || !selectedDate || !selectedTime"
            @click="handleApplyDateTime"
          >
            {{ $t('適用') }}
          </UiButton>
        </div>
      </div>

      <!-- 完了済み（実行日時なし）の予定解除: 完了日時の明示指定 -->
      <div
        v-else-if="activePanel === 'confirm-completed-at'"
        class="sub-panel"
      >
        <p class="confirm-description">
          {{ $t('完了済みTODOの予定を解除するには完了日時を指定してください') }}
        </p>
        <div class="form-row">
          <div class="form-group">
            <label for="quick-completed-date">{{ $t('完了日') }}</label>
            <UiInput
              id="quick-completed-date"
              v-model="completedDate"
              type="date"
            />
          </div>
          <div class="form-group">
            <label for="quick-completed-time">{{ $t('完了時刻') }}</label>
            <UiInput
              id="quick-completed-time"
              v-model="completedTime"
              type="time"
            />
          </div>
        </div>
        <div class="panel-actions">
          <UiButton
            variant="secondary"
            :disabled="isSubmitting"
            @click="handleBackToMenu"
          >
            {{ $t('キャンセル') }}
          </UiButton>
          <UiButton
            variant="primary"
            :disabled="isSubmitting || !completedDate || !completedTime"
            @click="handleConfirmCompletedAtAndClear"
          >
            {{ $t('完了日時を確定して予定を解除') }}
          </UiButton>
        </div>
      </div>

      <!-- 未完了（手動実行日時あり）の予定解除: 実行日時クリアの明示確認 -->
      <div
        v-else-if="activePanel === 'confirm-clear-executed'"
        class="sub-panel"
      >
        <p class="confirm-description warning">
          {{ $t('日時なしに変更すると、設定済みの実行日時（{executedAt}）がクリアされます。続行しますか？', { executedAt: existingExecutedAtLabel }) }}
        </p>
        <div class="panel-actions">
          <UiButton
            variant="secondary"
            :disabled="isSubmitting"
            @click="handleBackToMenu"
          >
            {{ $t('キャンセル') }}
          </UiButton>
          <UiButton
            variant="danger"
            :disabled="isSubmitting"
            @click="handleConfirmClearExecutedAt"
          >
            {{ $t('実行日時をクリアして予定を解除') }}
          </UiButton>
        </div>
      </div>
    </div>
  </UiModal>
</template>

<style lang="scss" scoped>
.quick-schedule {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.target-title {
  font-size: 14px;
  font-weight: 600;
  color: #333;
  margin: 0;
  word-break: break-word;

  .dark-mode & {
    color: #e0e0e0;
  }
}

.error-banner {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 10px 12px;
  border-radius: 8px;
  background-color: #ffebee;
  color: #c62828;
  font-size: 13px;
  line-height: 1.4;
  margin: 0;

  .dark-mode & {
    background-color: rgba(244, 67, 54, 0.16);
    color: #ef9a9a;
  }
}

.menu-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.action-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 44px;
  padding: 10px 12px;
  border: 1px solid #e0e0e0;
  border-radius: 8px;
  background-color: #ffffff;
  color: #333;
  font-size: 14px;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;

  &:hover:not(:disabled) {
    background-color: #f5f7fa;
    border-color: #4a90d9;
  }

  &:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  &.danger {
    color: #d32f2f;
    border-color: rgba(211, 47, 47, 0.35);

    &:hover:not(:disabled) {
      background-color: #ffebee;
      border-color: #d32f2f;
    }
  }

  .action-label {
    font-weight: 500;
    flex-shrink: 0;
  }

  .action-sub {
    margin-left: auto;
    font-size: 12px;
    color: #666;
    text-align: right;
  }

  .chevron {
    margin-left: auto;
    color: #999;
  }

  .dark-mode & {
    background-color: #2a2a2a;
    border-color: #444;
    color: #e0e0e0;

    &:hover:not(:disabled) {
      background-color: #333;
      border-color: #4a90d9;
    }

    &.danger {
      color: #ef9a9a;
      border-color: rgba(239, 154, 154, 0.35);

      &:hover:not(:disabled) {
        background-color: rgba(244, 67, 54, 0.15);
      }
    }

    .action-sub {
      color: #b0b0b0;
    }
  }
}

.meal-guard-note,
.info-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 12px;
  line-height: 1.5;
  color: #666;
  margin: 0;

  .dark-mode & {
    color: #b0b0b0;
  }
}

.sub-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.confirm-description {
  font-size: 13px;
  line-height: 1.5;
  color: #444;
  margin: 0;

  &.warning {
    color: #b71c1c;
  }

  .dark-mode & {
    color: #d0d0d0;

    &.warning {
      color: #ef9a9a;
    }
  }
}

.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;

  @media (max-width: 380px) {
    grid-template-columns: 1fr;
  }
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 4px;

  label {
    font-size: 13px;
    font-weight: 500;
    color: #666;

    .dark-mode & {
      color: #b0b0b0;
    }
  }
}

.panel-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  flex-wrap: wrap;
}
</style>
