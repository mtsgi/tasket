<script setup lang="ts">
/**
 * アイテム編集モーダルコンポーネント
 * 既存アイテムの編集・削除機能を提供
 */
import type {
  CompletedAtConfirmation,
  ExecutedAtClearConfirmation,
  Item,
  ItemEditPayload,
  ItemType,
  MealLog,
  ScheduleMode,
} from '~/types/item'
import MealAiEstimator from '~/components/shared/MealAiEstimator.vue'
import { useItemsStore } from '~/stores/items'
import { formatDate, formatDateTime, formatTime, formatYearMonth } from '~/utils/dateHelpers'
import { ExpenseCategoryError } from '~/utils/expenseCategories'
import ExpenseCategorySelect from '~/components/shared/ExpenseCategorySelect.vue'
import { clearMealLogRefs } from '~/utils/mealLog'
import { applyMealAiEstimationToRefs, type MealAiNutritionEstimation } from '~/utils/mealAi'
import { ALBUM_MAX_PHOTOS } from '~/utils/constants'
import {
  buildScheduledDateTimeExplicit,
  createCompletedAtConfirmation,
  createExecutedAtClearConfirmation,
  getEffectiveToday,
  ItemScheduleError,
  ItemScheduleTransitionError,
} from '~/utils/itemSchedule'
import {
  isEnterSubmitEvent,
  shouldPreventEnterImplicitSubmit,
  submitFormElement,
} from '~/utils/keyboard'

const props = defineProps<{
  item: Item
}>()

const emit = defineEmits<{
  close: []
}>()

const { t } = useI18n()
const itemsStore = useItemsStore()
const settings = useSettingsStore()

const latestItem = computed(() =>
  itemsStore.items.find(entry => entry.id === props.item.id) ?? props.item,
)

const initialEffectiveToday = getEffectiveToday(settings.dateChangeLine)

// 編集開始時の不変スナップショット（差分ベースの部分更新に使用）
const initialSnapshot = {
  title: props.item.title.trim(),
  amount: props.item.amount,
  type: props.item.type as ItemType,
  schedule_mode: props.item.schedule_mode as ScheduleMode,
  scheduled_date: props.item.schedule_mode === 'date' ? props.item.scheduled_date : null,
  scheduled_at_date: props.item.schedule_mode === 'datetime' ? formatDate(props.item.scheduled_at) : '',
  scheduled_at_time: props.item.schedule_mode === 'datetime' ? formatTime(props.item.scheduled_at) : '',
  executed_at: props.item.executed_at ? new Date(props.item.executed_at.getTime()) : null,
  notes: (props.item.notes || '').trim(),
  mealLog: props.item.mealLog ? { ...props.item.mealLog } : undefined,
  photos: props.item.photos ? [...props.item.photos] : [],
  is_important: props.item.is_important ?? false,
}

function areMealLogsEqual(a: MealLog | undefined, b: MealLog | undefined): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (a.calories ?? undefined) === (b.calories ?? undefined)
    && (a.protein ?? undefined) === (b.protein ?? undefined)
    && (a.carbs ?? undefined) === (b.carbs ?? undefined)
    && (a.fat ?? undefined) === (b.fat ?? undefined)
    && (a.photo ?? undefined) === (b.photo ?? undefined)
    && (a.memo ?? '') === (b.memo ?? '')
}

function areStringArraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  return a.every((entry, idx) => entry === b[idx])
}

// フォームの状態
const title = ref(props.item.title)
const amount = ref(props.item.amount)
const type = ref<ItemType>(props.item.type)
const scheduleMode = ref<ScheduleMode>(props.item.schedule_mode)
const date = ref(
  props.item.schedule_mode === 'datetime'
    ? formatDate(props.item.scheduled_at)
    : props.item.schedule_mode === 'date'
      ? props.item.scheduled_date
      : initialEffectiveToday,
)
const time = ref(
  props.item.schedule_mode === 'datetime'
    ? formatTime(props.item.scheduled_at)
    : '12:00',
)
const notes = ref(props.item.notes || '')
const isImportant = ref(props.item.is_important ?? false)
const categoryError = ref('')
const scheduleError = ref('')

// 実績日時 / 完了日時の状態（予定日とは独立管理し、明示編集されない限り元の秒・ミリ秒を保持）
const executedDate = ref(
  props.item.executed_at ? formatDate(props.item.executed_at) : '',
)
const executedTime = ref(
  props.item.executed_at ? formatTime(props.item.executed_at) : '',
)
const executedAtEdited = ref(false)

// 完了済み（executed_at: null）→ none への遷移時に、明示的な完了日時確定とスナップショット照合を要求する状態
const needsCompletedAtConfirmation = ref(false)
const pendingCompletedAtConfirmation = ref<CompletedAtConfirmation | null>(null)
// 未完了（手動 executed_at あり）→ none への遷移時に、スナップショット照合付きの明示確認を要求する状態
const needsClearExecutedConfirmation = ref(false)
const confirmClearExecutedAt = ref(false)
const pendingClearExecutedLabel = ref('')
const pendingClearConfirmation = ref<ExecutedAtClearConfirmation | null>(null)

const scheduledAt = computed<Date | null>(() => {
  if (scheduleMode.value !== 'datetime' || !date.value) return null
  return buildScheduledDateTimeExplicit(date.value, time.value || '00:00')
})
const { category, changes: categoryChanges } = useExpenseCategoryAssignment(title, type, scheduledAt, props.item)

// 食事ログの状態
const showMealLog = ref(!!props.item.mealLog)
const mealCalories = ref<number | undefined>(props.item.mealLog?.calories)
const mealProtein = ref<number | undefined>(props.item.mealLog?.protein)
const mealCarbs = ref<number | undefined>(props.item.mealLog?.carbs)
const mealFat = ref<number | undefined>(props.item.mealLog?.fat)
const mealPhoto = ref<string | undefined>(props.item.mealLog?.photo)
const mealMemo = ref<string>(props.item.mealLog?.memo || '')
const isMealAiBusy = ref(false)
const mealAiEstimatorRef = ref<InstanceType<typeof MealAiEstimator> | null>(null)

// アルバム機能の状態（TODO・支出・収入用の写真）
const albumPhotos = ref<string[]>(props.item.photos ? [...props.item.photos] : [])
const showPhotoGallery = ref(false)
const showCalculator = ref(false)

const isSubmitting = ref(false)
const editFormId = useId()
const formRef = ref<HTMLFormElement | null>(null)

// 食事ログ＋日時なしの矛盾チェック（暗黙削除せず警告で日付指定を促す）
const hasMealLogScheduleConflict = computed(() =>
  type.value === 'todo' && showMealLog.value && scheduleMode.value === 'none',
)

// 完了済み none で完了日時入力を表示すべきか
const showCompletedDateTimeInput = computed(() =>
  type.value === 'todo' && scheduleMode.value === 'none' && (latestItem.value.is_completed || needsCompletedAtConfirmation.value),
)

// 未完了 none の場合は通常の実績日時入力を隠す
const showStandardExecutedTimeInput = computed(() =>
  scheduleMode.value !== 'none',
)

// オートコンプリート候補を取得
const autocompleteSuggestions = computed(() => {
  if (scheduleMode.value === 'none' || !date.value) {
    return itemsStore.getUniqueTodoTitles
  }
  return itemsStore.getUniqueItemTitlesByMonth(formatYearMonth(date.value))
})

function onExecutedDateInput() {
  executedAtEdited.value = true
  if (executedDate.value && !executedTime.value) {
    executedTime.value = '00:00'
  }
}

function onExecutedTimeInput() {
  executedAtEdited.value = true
  if (executedTime.value && !executedDate.value) {
    executedDate.value = date.value || getEffectiveToday(settings.dateChangeLine)
  }
}

function onCompletedDateTimeInput() {
  executedAtEdited.value = true
}

function buildEditedExecutedAt(): Date | null {
  if (scheduleMode.value === 'none') {
    if (latestItem.value.is_completed || needsCompletedAtConfirmation.value) {
      if (!executedDate.value || !executedTime.value) return null
      return buildScheduledDateTimeExplicit(executedDate.value, executedTime.value)
    }
    return null
  }
  if (!executedDate.value && !executedTime.value) return null
  const baseDate = executedDate.value || date.value || getEffectiveToday(settings.dateChangeLine)
  const baseTime = executedTime.value || '00:00'
  return buildScheduledDateTimeExplicit(baseDate, baseTime)
}

function prepareUnscheduledExecutedState() {
  scheduleError.value = ''
  confirmClearExecutedAt.value = false
  needsClearExecutedConfirmation.value = false
  needsCompletedAtConfirmation.value = false
  pendingCompletedAtConfirmation.value = null
  pendingClearConfirmation.value = null

  if (latestItem.value.is_completed) {
    if (!latestItem.value.executed_at) {
      needsCompletedAtConfirmation.value = true
      pendingCompletedAtConfirmation.value = createCompletedAtConfirmation(
        latestItem.value.executed_at,
        latestItem.value.is_completed,
      )
    }
    if (!executedDate.value || !executedTime.value) {
      const refDate = latestItem.value.executed_at ?? new Date()
      executedDate.value = formatDate(refDate)
      executedTime.value = formatTime(refDate)
    }
  }
  else {
    const dbExecutedAt = latestItem.value.executed_at
    const displayExecutedAt = executedAtEdited.value
      ? (buildEditedExecutedAt() ?? dbExecutedAt)
      : (dbExecutedAt ?? initialSnapshot.executed_at)
    if (displayExecutedAt) {
      pendingClearExecutedLabel.value = formatDateTime(displayExecutedAt)
      pendingClearConfirmation.value = createExecutedAtClearConfirmation(
        dbExecutedAt ?? displayExecutedAt,
        latestItem.value.is_completed,
      )
      needsClearExecutedConfirmation.value = true
    }
  }
}

function resetUnscheduledConfirmationState() {
  if (needsCompletedAtConfirmation.value && !executedAtEdited.value) {
    executedDate.value = latestItem.value.executed_at ? formatDate(latestItem.value.executed_at) : ''
    executedTime.value = latestItem.value.executed_at ? formatTime(latestItem.value.executed_at) : ''
  }
  needsCompletedAtConfirmation.value = false
  pendingCompletedAtConfirmation.value = null
  needsClearExecutedConfirmation.value = false
  confirmClearExecutedAt.value = false
  pendingClearConfirmation.value = null
}

function selectScheduleMode(nextMode: ScheduleMode) {
  if (type.value !== 'todo' && nextMode !== 'datetime') return
  scheduleMode.value = nextMode
  scheduleError.value = ''

  if (nextMode === 'none') {
    prepareUnscheduledExecutedState()
  }
  else {
    resetUnscheduledConfirmationState()
    if (!date.value) date.value = getEffectiveToday(settings.dateChangeLine)
    if (nextMode === 'datetime' && !time.value) time.value = '12:00'
  }
}

/**
 * アイテム種別を選択
 */
function selectType(newType: ItemType) {
  type.value = newType
  showCalculator.value = false
  scheduleError.value = ''
  if (newType !== 'todo') {
    scheduleMode.value = 'datetime'
    resetUnscheduledConfirmationState()
    if (!date.value) date.value = getEffectiveToday(settings.dateChangeLine)
    if (!time.value) time.value = '12:00'
  }
}

/**
 * タイトル・金額入力欄での Enter キー確定処理
 */
function handleEnterSubmit(event: KeyboardEvent) {
  if (showCalculator.value) return
  if (showPhotoGallery.value) {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault()
    }
    return
  }
  if (shouldPreventEnterImplicitSubmit(event)) {
    event.preventDefault()
    return
  }
  if (!isEnterSubmitEvent(event)) return
  event.preventDefault()
  if (isSubmitting.value || isMealAiBusy.value || hasMealLogScheduleConflict.value) return
  submitFormElement(formRef.value, handleSubmit)
}

/**
 * フォーム送信処理（開始時スナップショットとの差分のみを部分更新ペイロードとして単一 TX で適用）
 */
async function handleSubmit() {
  if (
    isSubmitting.value
    || showCalculator.value
    || showPhotoGallery.value
    || !title.value.trim()
    || isMealAiBusy.value
    || hasMealLogScheduleConflict.value
  ) return
  if (needsClearExecutedConfirmation.value && !confirmClearExecutedAt.value) {
    scheduleError.value = t('実行日時のクリアに同意してから保存してください')
    return
  }
  if (showCompletedDateTimeInput.value && (!executedDate.value || !executedTime.value)) {
    scheduleError.value = t('完了日時を指定してください')
    return
  }

  isSubmitting.value = true
  try {
    categoryError.value = ''
    scheduleError.value = ''

    const payload: ItemEditPayload = {}

    const trimmedTitle = title.value.trim()
    if (trimmedTitle !== initialSnapshot.title) {
      payload.title = trimmedTitle
    }

    if (type.value !== initialSnapshot.type) {
      payload.type = type.value
    }

    const resolvedAmount = type.value === 'todo' ? 0 : amount.value
    if (type.value !== initialSnapshot.type || resolvedAmount !== initialSnapshot.amount) {
      payload.amount = resolvedAmount
    }

    const trimmedNotes = notes.value.trim()
    if (trimmedNotes !== initialSnapshot.notes) {
      payload.notes = trimmedNotes
    }

    if (type.value === 'todo' && isImportant.value !== initialSnapshot.is_important) {
      payload.is_important = isImportant.value
    }

    // 予定フィールドの差分判定（未変更時は省略し、最新 DB の予定・秒・ミリ秒を保持）
    const scheduleChanged = (
      scheduleMode.value !== initialSnapshot.schedule_mode
      || (scheduleMode.value === 'date' && date.value !== initialSnapshot.scheduled_date)
      || (scheduleMode.value === 'datetime' && (
        date.value !== initialSnapshot.scheduled_at_date
        || time.value !== initialSnapshot.scheduled_at_time
      ))
    )
    if (scheduleChanged) {
      if (scheduleMode.value === 'none') {
        payload.schedule = { schedule_mode: 'none' }
      }
      else if (scheduleMode.value === 'date') {
        payload.schedule = { schedule_mode: 'date', scheduled_date: date.value }
      }
      else if (scheduledAt.value) {
        payload.schedule = { schedule_mode: 'datetime', scheduled_at: scheduledAt.value }
      }
    }

    // カテゴリ変更（未変更時は省略し、別タブのカテゴリ変更を保持）
    const catChange = categoryChanges()
    if ('categoryId' in catChange) {
      payload.hasCategoryChange = true
      payload.categoryId = catChange.categoryId
    }

    // 食事ログの差分判定（未変更時は省略し、別タブの追加・編集を保持）
    const currentMealLog: MealLog | undefined = showMealLog.value && type.value !== 'income'
      ? {
          calories: mealCalories.value,
          protein: mealProtein.value,
          carbs: mealCarbs.value,
          fat: mealFat.value,
          photo: mealPhoto.value,
          memo: mealMemo.value,
        }
      : undefined
    if (!areMealLogsEqual(currentMealLog, initialSnapshot.mealLog)) {
      payload.hasMealLogChange = true
      payload.mealLog = currentMealLog
    }

    // アルバム写真の差分判定（未変更時は省略し、別タブの写真追加・削除を保持）
    if (!areStringArraysEqual(albumPhotos.value, initialSnapshot.photos)) {
      payload.hasPhotosChange = true
      payload.photos = albumPhotos.value.length > 0 ? [...albumPhotos.value] : undefined
    }

    // 実績日時の差分判定（明示編集・完了日時確定時のみ送信し、未編集時は秒・ミリ秒を含め保持）
    if (executedAtEdited.value || needsCompletedAtConfirmation.value) {
      payload.hasExecutedAtChange = true
      payload.executed_at = buildEditedExecutedAt()
    }

    // 完了済み TODO（executed_at: null）の完了日時確定スナップショット
    if (needsCompletedAtConfirmation.value && pendingCompletedAtConfirmation.value) {
      payload.completedAtConfirmation = pendingCompletedAtConfirmation.value
    }

    // 実績日時クリア確認スナップショット（確認済みかつ対象スナップショットがある場合のみ送信）
    if (
      needsClearExecutedConfirmation.value
      && confirmClearExecutedAt.value
      && pendingClearConfirmation.value
    ) {
      payload.clearExecutedAtConfirmation = pendingClearConfirmation.value
    }

    await itemsStore.updateItemWithEdit(props.item.id, payload)

    emit('close')
  }
  catch (error) {
    if (error instanceof ExpenseCategoryError) {
      categoryError.value = t(error.i18nKey)
      await useExpenseCategoriesStore().fetchCategories()
      return
    }
    if (error instanceof ItemScheduleTransitionError) {
      if (error.code === 'NEEDS_COMPLETED_AT') {
        const latest = error.latestItem ?? latestItem.value
        const refDate = error.suggestedExecutedAt ?? new Date()
        executedDate.value = formatDate(refDate)
        executedTime.value = formatTime(refDate)
        executedAtEdited.value = false
        needsCompletedAtConfirmation.value = true
        pendingCompletedAtConfirmation.value = createCompletedAtConfirmation(latest.executed_at, latest.is_completed)
        needsClearExecutedConfirmation.value = false
        confirmClearExecutedAt.value = false
        pendingClearConfirmation.value = null
        scheduleError.value = t(error.i18nKey)
        return
      }
      if (error.code === 'NEEDS_CLEAR_EXECUTED_AT_CONFIRMATION') {
        const latest = error.latestItem ?? latestItem.value
        const targetExecutedAt = error.existingExecutedAt ?? latest.executed_at
        needsCompletedAtConfirmation.value = false
        pendingCompletedAtConfirmation.value = null
        if (targetExecutedAt) {
          pendingClearExecutedLabel.value = formatDateTime(targetExecutedAt)
          pendingClearConfirmation.value = createExecutedAtClearConfirmation(targetExecutedAt, latest.is_completed)
        }
        else {
          pendingClearExecutedLabel.value = ''
          pendingClearConfirmation.value = null
        }
        needsClearExecutedConfirmation.value = true
        confirmClearExecutedAt.value = false
        scheduleError.value = t(error.i18nKey)
        return
      }
      if (error.code === 'CONCURRENT_STATE_CHANGED') {
        confirmClearExecutedAt.value = false
        needsClearExecutedConfirmation.value = false
        pendingClearConfirmation.value = null
        needsCompletedAtConfirmation.value = false
        pendingCompletedAtConfirmation.value = null
        if (error.latestItem) {
          const latest = error.latestItem
          if (latest.is_completed && latest.executed_at === null && scheduleMode.value === 'none') {
            const refDate = new Date()
            executedDate.value = formatDate(refDate)
            executedTime.value = formatTime(refDate)
            executedAtEdited.value = false
            needsCompletedAtConfirmation.value = true
            pendingCompletedAtConfirmation.value = createCompletedAtConfirmation(latest.executed_at, latest.is_completed)
          }
          else {
            executedDate.value = latest.executed_at ? formatDate(latest.executed_at) : ''
            executedTime.value = latest.executed_at ? formatTime(latest.executed_at) : ''
            executedAtEdited.value = false
            if (!latest.is_completed && latest.executed_at && scheduleMode.value === 'none') {
              pendingClearExecutedLabel.value = formatDateTime(latest.executed_at)
              pendingClearConfirmation.value = createExecutedAtClearConfirmation(latest.executed_at, latest.is_completed)
              needsClearExecutedConfirmation.value = true
              confirmClearExecutedAt.value = false
            }
          }
        }
        scheduleError.value = t(error.i18nKey)
        return
      }
      scheduleError.value = t(error.i18nKey)
      return
    }
    if (error instanceof ItemScheduleError) {
      scheduleError.value = t(error.i18nKey)
      return
    }
    throw error
  }
  finally {
    isSubmitting.value = false
  }
}

/**
 * アイテム削除処理
 */
async function handleDelete() {
  if (isMealAiBusy.value) return
  if (confirm(t('このアイテムを削除しますか？'))) {
    await itemsStore.deleteItemById(props.item.id)
    emit('close')
  }
}

/**
 * 実績日時をクリア
 */
function clearExecutedTime() {
  executedTime.value = ''
  executedDate.value = ''
  executedAtEdited.value = true
}

/**
 * 食事ログセクションの表示切り替え
 */
function toggleMealLog() {
  showMealLog.value = !showMealLog.value
}

/**
 * 食事ログを削除
 */
function deleteMealLog() {
  mealAiEstimatorRef.value?.reset()
  isMealAiBusy.value = false
  clearMealLogRefs({
    showMealLog,
    mealCalories,
    mealProtein,
    mealCarbs,
    mealFat,
    mealPhoto,
    mealMemo,
  })
}

/**
 * 画像ファイルを選択（食事ログ用）
 */
function handlePhotoUpload(event: Event) {
  if (isMealAiBusy.value) return
  const input = event.target as HTMLInputElement
  if (input.files && input.files[0]) {
    const file = input.files[0]
    const reader = new FileReader()
    reader.onload = (e) => {
      mealPhoto.value = e.target?.result as string
    }
    reader.readAsDataURL(file)
  }
}

/**
 * AIによる栄養素推定結果を入力欄へ一括反映
 */
function handleApplyMealAiEstimation(estimation: MealAiNutritionEstimation) {
  applyMealAiEstimationToRefs(estimation, {
    mealCalories,
    mealProtein,
    mealFat,
    mealCarbs,
  })
}

/**
 * AIが認識した料理名をアイテムの「タイトル」へ反映
 */
function handleApplyMealAiTitle(dishName: string) {
  title.value = dishName
}

/**
 * AIが認識した料理・食品を「食事メモ」へ追記
 */
function handleAppendMealAiMemo(memoText: string) {
  const current = mealMemo.value.trim()
  if (!current) {
    mealMemo.value = memoText
  }
  else if (!current.includes(memoText)) {
    mealMemo.value = `${current}\n${memoText}`
  }
}

/**
 * アルバム写真を追加
 */
function handleAlbumPhotoAdded(photo: string) {
  albumPhotos.value.push(photo)
}

/**
 * アルバム写真を削除
 */
function handleAlbumPhotoDeleted(index: number) {
  // Proxyオブジェクトを避けるため、filterを使用して新しい配列を作成
  albumPhotos.value = albumPhotos.value.filter((_, i) => i !== index)
}

/**
 * 電卓結果を金額へ反映
 */
function applyCalculatedAmount(value: number) {
  amount.value = value
  showCalculator.value = false
}
</script>

<template>
  <UiModal
    :show="true"
    :dark="settings.darkMode"
    :title="$t('アイテムを編集')"
    @close="emit('close')"
  >
    <form
      :id="editFormId"
      ref="formRef"
      class="edit-form"
      @submit.prevent="handleSubmit"
    >
      <!-- 種別選択ボタン（横並び） -->
      <div class="form-group">
        <div class="type-buttons">
          <UiButton
            variant="secondary"
            class="type-btn type-todo"
            :class="{ active: type === 'todo' }"
            @click="selectType('todo')"
          >
            <Icon name="mdi:checkbox-marked-outline" />
            {{ $t('TODO') }}
          </UiButton>
          <UiButton
            variant="secondary"
            class="type-btn type-expense"
            :class="{ active: type === 'expense' }"
            @click="selectType('expense')"
          >
            <Icon name="mdi:cart-outline" />
            {{ $t('支出') }}
          </UiButton>
          <UiButton
            variant="secondary"
            class="type-btn type-income"
            :class="{ active: type === 'income' }"
            @click="selectType('income')"
          >
            <Icon name="mdi:wallet-plus-outline" />
            {{ $t('収入') }}
          </UiButton>
        </div>
      </div>

      <!-- 予定状態選択（TODOのみ3状態） -->
      <div
        v-if="type === 'todo'"
        class="form-group"
      >
        <label>{{ $t('予定') }}</label>
        <div class="schedule-mode-buttons">
          <UiButton
            variant="secondary"
            class="mode-btn"
            :class="{ active: scheduleMode === 'none' }"
            @click="selectScheduleMode('none')"
          >
            {{ $t('日時なし') }}
          </UiButton>
          <UiButton
            variant="secondary"
            class="mode-btn"
            :class="{ active: scheduleMode === 'date' }"
            @click="selectScheduleMode('date')"
          >
            {{ $t('日付のみ') }}
          </UiButton>
          <UiButton
            variant="secondary"
            class="mode-btn"
            :class="{ active: scheduleMode === 'datetime' }"
            @click="selectScheduleMode('datetime')"
          >
            {{ $t('日時指定') }}
          </UiButton>
        </div>
      </div>

      <!-- 食事ログ＋日時なし警告（既存食事ログは消去しない） -->
      <div
        v-if="hasMealLogScheduleConflict"
        class="schedule-warning"
        role="alert"
      >
        <Icon name="mdi:alert-circle-outline" />
        <div class="warning-body">
          <p>{{ $t('食事ログ付きTODOには日付の指定が必要です。「日付のみ」または「日時指定」を選択するか、食事ログを削除してください') }}</p>
          <UiButton
            variant="secondary"
            size="small"
            @click="selectScheduleMode('date')"
          >
            {{ $t('日付のみにする') }}
          </UiButton>
        </div>
      </div>

      <!-- 予定関連エラー -->
      <p
        v-if="scheduleError"
        class="schedule-error"
        role="alert"
      >
        {{ scheduleError }}
      </p>

      <!-- 日付・予定時刻（date / datetime） -->
      <div
        v-if="scheduleMode === 'date' || scheduleMode === 'datetime'"
        class="form-row"
      >
        <div class="form-group">
          <label for="edit-date">{{ $t('日付') }}</label>
          <UiInput
            id="edit-date"
            v-model="date"
            type="date"
            required
          />
        </div>
        <div
          v-if="scheduleMode === 'datetime'"
          class="form-group"
        >
          <label for="edit-time">{{ $t('予定時刻') }}</label>
          <UiInput
            id="edit-time"
            v-model="time"
            type="time"
            required
          />
        </div>
      </div>

      <!-- 完了済み・日時なし TODO の完了日時（明示確定必須） -->
      <div
        v-if="showCompletedDateTimeInput"
        class="completed-datetime-box"
      >
        <p class="box-hint">
          {{ needsCompletedAtConfirmation
            ? $t('完了済みTODOの予定を解除するには完了日時を確認・確定してください')
            : $t('完了日時（必須）') }}
        </p>
        <div class="form-row">
          <div class="form-group">
            <label for="edit-completed-date">{{ $t('完了日') }}</label>
            <UiInput
              id="edit-completed-date"
              v-model="executedDate"
              type="date"
              required
              @update:model-value="onCompletedDateTimeInput"
            />
          </div>
          <div class="form-group">
            <label for="edit-completed-time">{{ $t('完了時刻') }}</label>
            <UiInput
              id="edit-completed-time"
              v-model="executedTime"
              type="time"
              required
              @update:model-value="onCompletedDateTimeInput"
            />
          </div>
        </div>
      </div>

      <!-- 未完了・手動実行日時あり → 日時なし変更時の明示確認 -->
      <div
        v-if="needsClearExecutedConfirmation && scheduleMode === 'none'"
        class="clear-executed-confirm"
        role="alert"
      >
        <p>
          {{ $t('日時なしに変更すると、設定済みの実行日時（{executedAt}）がクリアされます。続行しますか？', { executedAt: pendingClearExecutedLabel }) }}
        </p>
        <label class="checkbox-label">
          <UiCheckbox v-model="confirmClearExecutedAt" />
          <span>{{ $t('実行日時がクリアされることに同意して予定を解除する') }}</span>
        </label>
      </div>

      <!-- 実績日時（予定日とは独立管理。date / datetime 時のみ表示） -->
      <div
        v-if="showStandardExecutedTimeInput"
        class="form-row"
      >
        <div class="form-group">
          <label for="edit-executed-date">
            {{ $t('実行日（任意）') }}
          </label>
          <UiInput
            id="edit-executed-date"
            v-model="executedDate"
            type="date"
            @update:model-value="onExecutedDateInput"
          />
        </div>
        <div class="form-group">
          <label for="edit-executed-time">
            {{ $t('実行時刻（任意）') }}
          </label>
          <div class="time-input-with-clear">
            <UiInput
              id="edit-executed-time"
              v-model="executedTime"
              type="time"
              :placeholder="$t('未設定')"
              @update:model-value="onExecutedTimeInput"
            />
            <UiButton
              v-if="executedDate || executedTime"
              variant="secondary"
              icon
              class="btn-clear"
              :aria-label="$t('実行時刻をクリア')"
              @click="clearExecutedTime"
            >
              <Icon name="mdi:close-circle" />
            </UiButton>
          </div>
        </div>
      </div>

      <div class="form-group">
        <label for="edit-title">{{ $t('タイトル') }}</label>
        <UiAutocomplete
          id="edit-title"
          v-model="title"
          :suggestions="autocompleteSuggestions"
          :placeholder="$t('アイテム名を入力')"
          enterkeyhint="done"
          required
          @enter="handleEnterSubmit"
        />
      </div>

      <!-- 備考 -->
      <div class="form-group">
        <label for="edit-notes">{{ $t('備考') }}</label>
        <textarea
          id="edit-notes"
          v-model="notes"
          class="form-control textarea"
          :placeholder="$t('備考（任意）')"
          rows="2"
        />
      </div>

      <!-- 重要フラグ（TODOの場合のみ表示） -->
      <div
        v-if="type === 'todo'"
        class="form-group important-flag-group"
      >
        <label class="checkbox-label">
          <UiCheckbox
            v-model="isImportant"
          />
          <Icon
            :name="isImportant ? 'mdi:star' : 'mdi:star-outline'"
            :class="{ important: isImportant }"
          />
          <span>{{ $t('重要') }}</span>
        </label>
      </div>

      <ExpenseCategorySelect
        v-if="type === 'expense'"
        v-model="category"
        class="form-group"
      />
      <p
        v-if="categoryError"
        role="alert"
      >
        {{ categoryError }}
      </p>

      <!-- 食事ログセクション（TODOまたは支出の場合のみ表示） -->
      <div
        v-if="type === 'todo' || type === 'expense'"
        class="meal-log-section"
      >
        <div class="meal-log-buttons">
          <button
            type="button"
            class="meal-log-toggle"
            :disabled="isMealAiBusy"
            @click="toggleMealLog"
          >
            <Icon :name="showMealLog ? 'mdi:chevron-up' : 'mdi:chevron-down'" />
            {{ $t('食事ログを追加') }}
          </button>
          <UiButton
            v-if="showMealLog"
            variant="danger"
            icon
            :disabled="isMealAiBusy"
            :aria-label="$t('食事ログを削除')"
            @click="deleteMealLog"
          >
            <Icon name="mdi:delete" />
          </UiButton>
        </div>

        <div
          v-if="showMealLog"
          class="meal-log-form"
        >
          <div class="form-row">
            <div class="form-group">
              <label>{{ $t('カロリー') }}</label>
              <UiInput
                v-model.number="mealCalories"
                type="number"
                :disabled="isMealAiBusy"
                :placeholder="$t('{value}kcal', { value: '0' })"
              />
            </div>
          </div>

          <div class="form-row">
            <div class="form-group">
              <label>{{ $t('タンパク質') }}</label>
              <UiInput
                v-model.number="mealProtein"
                type="number"
                step="0.1"
                :disabled="isMealAiBusy"
                :placeholder="$t('{value}g', { value: '0' })"
              />
            </div>
            <div class="form-group">
              <label>{{ $t('炭水化物') }}</label>
              <UiInput
                v-model.number="mealCarbs"
                type="number"
                step="0.1"
                :disabled="isMealAiBusy"
                :placeholder="$t('{value}g', { value: '0' })"
              />
            </div>
            <div class="form-group">
              <label>{{ $t('脂質') }}</label>
              <UiInput
                v-model.number="mealFat"
                type="number"
                step="0.1"
                :disabled="isMealAiBusy"
                :placeholder="$t('{value}g', { value: '0' })"
              />
            </div>
          </div>

          <div class="form-group">
            <label>{{ $t('食事写真') }}</label>
            <div class="photo-upload">
              <input
                type="file"
                accept="image/*"
                :disabled="isMealAiBusy"
                @change="handlePhotoUpload"
              >
              <div
                v-if="mealPhoto"
                class="photo-preview"
              >
                <img
                  :src="mealPhoto"
                  alt="Meal photo"
                >
                <UiButton
                  variant="danger"
                  icon
                  class="delete-photo-btn"
                  :disabled="isMealAiBusy"
                  :aria-label="$t('写真を削除')"
                  @click="mealPhoto = undefined"
                >
                  <Icon name="mdi:delete" />
                </UiButton>
              </div>
              <MealAiEstimator
                ref="mealAiEstimatorRef"
                :photo="mealPhoto"
                :title="title"
                :meal-memo="mealMemo"
                :disabled="isSubmitting"
                @apply-estimation="handleApplyMealAiEstimation"
                @apply-title="handleApplyMealAiTitle"
                @append-memo="handleAppendMealAiMemo"
                @busy-change="isMealAiBusy = $event"
              />
            </div>
          </div>

          <div class="form-group">
            <label>{{ $t('食事メモ') }}</label>
            <textarea
              v-model="mealMemo"
              :disabled="isMealAiBusy"
              :placeholder="$t('食事メモ')"
              rows="2"
            />
          </div>
        </div>
      </div>

      <!-- アルバム機能（TODO・支出・収入対応） -->
      <div
        class="album-section"
      >
        <div class="album-header">
          <h4>
            <Icon name="mdi:image-multiple" />
            {{ $t('アルバム') }}
          </h4>
          <UiButton
            v-if="albumPhotos.length > 0"
            variant="secondary"
            size="small"
            @click="showPhotoGallery = true"
          >
            <Icon name="mdi:image-multiple-outline" />
            {{ $t('アルバムを表示') }} ({{ albumPhotos.length }})
          </UiButton>
        </div>
        <UiPhotoUpload
          :multiple="true"
          :max-photos="ALBUM_MAX_PHOTOS"
          :current-photo-count="albumPhotos.length"
          :label="$t('写真を追加')"
          @photo-added="handleAlbumPhotoAdded"
        />
        <div
          v-if="albumPhotos.length > 0"
          class="album-preview"
        >
          <div
            v-for="(photo, index) in albumPhotos.slice(0, 3)"
            :key="index"
            class="album-thumb"
          >
            <img
              :src="photo"
              :alt="`Photo ${index + 1}`"
            >
          </div>
          <div
            v-if="albumPhotos.length > 3"
            class="more-photos"
          >
            +{{ albumPhotos.length - 3 }}
          </div>
        </div>
      </div>

      <div class="form-group">
        <label for="edit-amount">{{ $t('金額') }}</label>
        <div class="amount-input-with-calculator">
          <UiInput
            id="edit-amount"
            v-model="amount"
            type="number"
            :min="0"
            :placeholder="$t('金額を入力')"
            :disabled="type === 'todo'"
            enterkeyhint="done"
            @keydown="handleEnterSubmit"
          />
          <UiButton
            variant="secondary"
            class="calculator-button"
            :disabled="type === 'todo'"
            @click="showCalculator = true"
          >
            <Icon name="mdi:calculator-variant-outline" />
            {{ $t('電卓') }}
          </UiButton>
        </div>
      </div>
    </form>
    <template #footer>
      <UiButton
        variant="danger"
        :disabled="isSubmitting || isMealAiBusy"
        @click="handleDelete"
      >
        <Icon name="mdi:delete" />
        {{ $t('削除') }}
      </UiButton>
      <UiButton
        variant="secondary"
        @click="emit('close')"
      >
        {{ $t('キャンセル') }}
      </UiButton>
      <UiButton
        type="submit"
        :form="editFormId"
        variant="primary"
        :disabled="isSubmitting || isMealAiBusy || !title.trim() || hasMealLogScheduleConflict || (needsClearExecutedConfirmation && !confirmClearExecutedAt) || (showCompletedDateTimeInput && (!executedDate || !executedTime))"
      >
        <Icon name="mdi:content-save" />
        {{ $t('保存') }}
      </UiButton>
    </template>

    <!-- アルバム写真ギャラリーモーダル -->
    <UiPhotoGallery
      :photos="albumPhotos"
      :show="showPhotoGallery"
      :allow-delete="true"
      :title="$t('アルバム')"
      @close="showPhotoGallery = false"
      @delete-photo="handleAlbumPhotoDeleted"
    />

    <UiAmountCalculator
      :show="showCalculator"
      :initial-value="amount"
      @close="showCalculator = false"
      @apply="applyCalculatedAmount"
    />
  </UiModal>
</template>

<style lang="scss" scoped>
/* 予定状態選択ボタン */
.schedule-mode-buttons {
  display: flex;
  gap: 8px;

  .mode-btn {
    flex: 1;
    padding: 8px 6px;
    font-size: 12px;

    &.active {
      background: #e3f2fd;
      color: #1976d2;
      border-color: #2196f3;

      .dark-mode & {
        background: rgba(33, 150, 243, 0.25);
        color: #90caf9;
      }
    }
  }
}

.schedule-warning,
.clear-executed-confirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  margin-bottom: 12px;
  border-radius: 8px;
  background-color: #fff8e1;
  border: 1px solid #ffe082;
  color: #795548;
  font-size: 13px;
  line-height: 1.5;

  p {
    margin: 0;
  }

  .warning-body {
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: flex-start;
  }

  .dark-mode & {
    background-color: rgba(255, 193, 7, 0.12);
    border-color: rgba(255, 193, 7, 0.35);
    color: #ffe082;
  }
}

.schedule-error {
  color: #d32f2f;
  font-size: 13px;
  margin: 0 0 12px;

  .dark-mode & {
    color: #ef9a9a;
  }
}

.completed-datetime-box {
  padding: 10px 12px;
  margin-bottom: 12px;
  border-radius: 8px;
  background-color: #f5f7fa;
  border: 1px solid #e0e0e0;

  .box-hint {
    margin: 0 0 8px;
    font-size: 12px;
    font-weight: 500;
    color: #555;
  }

  .dark-mode & {
    background-color: #262626;
    border-color: #444;

    .box-hint {
      color: #c0c0c0;
    }
  }
}

/* 種別選択ボタン */
.type-buttons {
  display: flex;
  gap: 8px;

  .type-btn {
    flex: 1;

    &.type-todo.active {
      background: #e3f2fd;
      color: #1976d2;
      border-color: #2196f3;
    }

    &.type-expense.active {
      background: #ffebee;
      color: #d32f2f;
      border-color: #f44336;
    }

    &.type-income.active {
      background: #e8f5e9;
      color: #388e3c;
      border-color: #4caf50;
    }
  }

  @media (max-width: 380px) {
    .type-btn {
      padding: 8px;
      font-size: 12px;
    }
  }
}

/* 実行時刻入力 */
.time-input-with-clear {
  position: relative;
  display: flex;
  align-items: center;

  .btn-clear {
    position: absolute;
    right: 8px;
  }
}

.amount-input-with-calculator {
  display: flex;
  gap: 8px;
  align-items: center;

  :deep(.ui-input) {
    flex: 1;
    min-width: 0;
  }

  .calculator-button {
    min-height: 44px;
    white-space: nowrap;
    flex-shrink: 0;
  }
}

.label-hint {
  font-size: 11px;
  color: #999;
  font-weight: normal;

  // ダークモード対応
  .dark-mode & {
    color: #888;
  }
}

/* 備考テキストエリア */
.textarea {
  width: 100%;
  padding: 8px 16px;
  border: 1px solid #e0e0e0;
  border-radius: 4px;
  font-size: 16px;
  font-family: inherit;
  resize: vertical;
  transition: border-color 0.15s ease;

  // ダークモード対応
  .dark-mode & {
    background-color: #2a2a2a;
    border-color: #444;
    color: #e0e0e0;
  }

  &:focus {
    outline: none;
    border-color: #4a90d9;
  }

  @media (max-width: 600px) {
    min-height: 44px;
    font-size: 16px;
  }
}

/* 食事ログセクション */
.meal-log-section {
  margin-bottom: 12px;

  .dark-mode & {
    border-color: #444;
  }
}

.meal-log-buttons {
  display: flex;
  gap: 8px;
  align-items: center;
}

.meal-log-toggle {
  flex: 1;
  padding: 8px 12px;
  border: 1px solid #e0e0e0;
  border-radius: 8px;
  background: none;
  font-size: 14px;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 8px;
  transition: all 0.2s;

  &:hover {
    background: #f5f7fa;
  }

  .dark-mode & {
    border-color: #444;
    color: #e0e0e0;

    &:hover {
      background: #333;
    }
  }
}

.meal-log-form {
  margin-top: 12px;
  padding: 8px;
  background: #f9fafb;
  border-radius: 8px;

  .dark-mode & {
    background: #2a2a2a;
  }

  .form-row {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;

    @media (max-width: 480px) {
      grid-template-columns: 1fr;
    }
  }

  .form-group {
    label {
      display: block;
      margin-bottom: 4px;
      font-size: 12px;
      color: #666;

      .dark-mode & {
        color: #b0b0b0;
      }
    }
    textarea {
      width: 100%;
      padding: 6px 10px;
      border: 1px solid #e0e0e0;
      border-radius: 6px;
      font-size: 14px;
      resize: vertical;

      .dark-mode & {
        background: #333333;
        border-color: #444444;
        color: #e0e0e0;
      }

      &:focus {
        outline: none;
        border-color: #4a90d9;
      }
    }
  }

  .photo-upload {
    input[type="file"] {
      font-size: 13px;
    }

    .photo-preview {
      margin-top: 8px;
      position: relative;

      img {
        width: 100%;
        max-height: 200px;
        object-fit: cover;
        border-radius: 8px;
        overflow: hidden;
      }

      .delete-photo-btn {
        position: absolute;
        top: 8px;
        right: 8px;
        min-width: auto;
        padding: 0 16px;
        opacity: 0.9;

        &:hover {
          opacity: 1;
        }
      }
    }
  }
}

/* アルバムセクション */
.album-section {
  margin-bottom: 12px;
  padding: 12px;
  background: #f9fafb;
  border-radius: 8px;

  .dark-mode & {
    background: #2a2a2a;
  }

  .album-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 12px;

    h4 {
      font-size: 14px;
      font-weight: 600;
      color: #333;
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 0;

      .dark-mode & {
        color: #e0e0e0;
      }
    }
  }

  .album-preview {
    display: flex;
    gap: 8px;
    margin-top: 12px;
    align-items: center;

    .album-thumb {
      width: 60px;
      height: 60px;
      border-radius: 6px;
      overflow: hidden;
      background: white;

      .dark-mode & {
        background: #333333;
      }

      img {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
    }

    .more-photos {
      font-size: 12px;
      color: #666;
      font-weight: 500;

      .dark-mode & {
        color: #b0b0b0;
      }
    }
  }
}

/* 重要フラグ */
.important-flag-group {
  .checkbox-label {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    font-size: 14px;

    .important {
      color: #ffc107;
    }
  }
}
</style>
