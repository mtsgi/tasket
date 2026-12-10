<script setup lang="ts">
/**
 * アイテム追加フォームコンポーネント
 * 新規アイテム（TODO、支出、収入）を作成するためのフォームを提供
 */
import type { ItemType } from '~/types/item'
import ExpenseCategorySelect from '~/components/shared/ExpenseCategorySelect.vue'
import { parseDate } from '~/utils/dateHelpers'
import { ExpenseCategoryError } from '~/utils/expenseCategories'
import MealAiEstimator from '~/components/shared/MealAiEstimator.vue'
import { clearMealLogRefs } from '~/utils/mealLog'
import { applyMealAiEstimationToRefs, type MealAiNutritionEstimation } from '~/utils/mealAi'
import { ALBUM_MAX_PHOTOS } from '~/utils/constants'

const props = defineProps<{
  date: string
}>()

const itemsStore = useItemsStore()
const presetsStore = usePresetsStore()
const settingsStore = useSettingsStore()
const { t } = useI18n()
const categoryError = ref('')

// フォームの状態
const title = ref('')
const amount = ref(0)
const type = ref<ItemType>('todo')
const time = ref('12:00')
const notes = ref('')
const isImportant = ref(false)

const scheduledAt = computed(() => {
  const [hours = 0, minutes = 0] = time.value.split(':').map(Number)
  const date = parseDate(props.date)
  // 変更線より前の時刻は実効日付の翌日に保存する。
  if (hours < settingsStore.dateChangeLine) date.setDate(date.getDate() + 1)
  date.setHours(hours, minutes, 0, 0)
  return date
})
const { category, preset: presetCategory, changes: categoryChanges, reset: resetCategory } = useExpenseCategoryAssignment(title, type, scheduledAt)

// 食事ログの状態
const showMealLog = ref(false)
const mealCalories = ref<number | undefined>()
const mealProtein = ref<number | undefined>()
const mealCarbs = ref<number | undefined>()
const mealFat = ref<number | undefined>()
const mealPhoto = ref<string | undefined>()
const mealMemo = ref('')
const isMealAiBusy = ref(false)
const mealAiEstimatorRef = ref<InstanceType<typeof MealAiEstimator> | null>(null)

// アルバム機能の状態（TODO用の写真）
const albumPhotos = ref<string[]>([])
const showPhotoGallery = ref(false)
const showCalculator = ref(false)

const isSubmitting = ref(false)

// プリセット選択のドロップダウン表示状態
const showPresetDropdown = ref(false)

// プリセットをロード
onMounted(async () => {
  await presetsStore.fetchPresets()
})

// 現在の種別に対応するプリセットを取得（時刻順にソート、日付変更線を考慮）
const filteredPresets = computed(() => {
  return presetsStore.getPresetsByTypeSorted(type.value, settingsStore.dateChangeLine)
})

// 現在の月の年月文字列を取得
const currentYearMonth = computed(() => {
  return formatYearMonth(props.date)
})

// オートコンプリート候補を取得（月内の一意のアイテム名）
const autocompleteSuggestions = computed(() => {
  return itemsStore.getUniqueItemTitlesByMonth(currentYearMonth.value)
})

/**
 * アイテム種別を選択
 */
function selectType(newType: ItemType) {
  type.value = newType
  showPresetDropdown.value = false // 種別を変更したらドロップダウンを閉じる
  showCalculator.value = false
}

/**
 * プリセットを選択してフォームに反映
 */
function selectPreset(presetId: string) {
  const preset = presetsStore.presets.find(p => p.id === presetId)
  if (preset) {
    title.value = preset.title
    time.value = preset.time
    type.value = preset.type
    amount.value = preset.amount
    notes.value = preset.notes
    presetCategory.value = preset.categoryId
    showPresetDropdown.value = false
  }
}

/**
 * プリセットドロップダウンの表示切り替え
 */
function togglePresetDropdown() {
  showPresetDropdown.value = !showPresetDropdown.value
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

/**
 * フォーム送信処理
 * 入力データからアイテムを作成し、ストアに追加
 * 注：作成後、種別と時刻はリセットしない（連続入力に便利）
 * 日付変更線を考慮して、0時〜日付変更線までの時刻の場合は翌日の日付を使用
 */
async function handleSubmit() {
  if (!title.value.trim() || isMealAiBusy.value) return

  isSubmitting.value = true
  try {
    categoryError.value = ''
    // 食事ログデータ
    const mealLogData = showMealLog.value
      ? {
          calories: mealCalories.value,
          protein: mealProtein.value,
          carbs: mealCarbs.value,
          fat: mealFat.value,
          photo: mealPhoto.value,
          memo: mealMemo.value,
        }
      : undefined

    await itemsStore.createItem({
      title: title.value.trim(),
      amount: type.value === 'todo' ? 0 : amount.value,
      type: type.value,
      scheduled_at: scheduledAt.value,
      ...categoryChanges(),
      notes: notes.value.trim(),
      mealLog: mealLogData,
      photos: albumPhotos.value.length > 0 ? albumPhotos.value : undefined,
      is_important: type.value === 'todo' ? isImportant.value : false,
    })

    // フォームをリセット（種別と時刻はリセットしない）
    title.value = ''
    resetCategory()
    amount.value = 0
    notes.value = ''
    isImportant.value = false
    // 食事ログもリセット
    mealAiEstimatorRef.value?.reset()
    isMealAiBusy.value = false
    mealCalories.value = undefined
    mealProtein.value = undefined
    mealCarbs.value = undefined
    mealFat.value = undefined
    mealPhoto.value = undefined
    mealMemo.value = ''
    showMealLog.value = false
    // アルバム写真もリセット
    albumPhotos.value = []
  }
  catch (error) {
    if (!(error instanceof ExpenseCategoryError)) throw error
    categoryError.value = t(error.i18nKey)
    await useExpenseCategoriesStore().fetchCategories()
  }
  finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <section class="item-form card">
    <h2>
      <Icon name="mdi:plus-circle-outline" />
      新規アイテム
    </h2>
    <form @submit.prevent="handleSubmit">
      <!-- プリセット選択 -->
      <div
        v-if="presetsStore.presets.length > 0"
        class="form-group"
      >
        <UiDropdown
          :show="showPresetDropdown"
          :empty-message="type === 'todo' ? $t('TODOのプリセットがありません') : type === 'expense' ? $t('支出のプリセットがありません') : $t('収入のプリセットがありません')"
          @toggle="togglePresetDropdown"
        >
          <template #trigger>
            <UiButton
              variant="secondary"
              block
            >
              <Icon name="mdi:bookmark-outline" />
              {{ $t('プリセットから選択') }}
              <Icon
                :name="showPresetDropdown ? 'mdi:chevron-up' : 'mdi:chevron-down'"
                class="dropdown-icon"
              />
            </UiButton>
          </template>
          <template
            v-if="filteredPresets.length > 0"
            #content
          >
            <div class="preset-list">
              <button
                v-for="preset in filteredPresets"
                :key="preset.id"
                type="button"
                class="preset-option"
                @click="selectPreset(preset.id)"
              >
                <div class="preset-time">
                  <Icon name="mdi:clock-outline" />
                  {{ preset.time }}
                </div>
                <div class="preset-title">
                  {{ preset.title }}
                </div>
              </button>
            </div>
          </template>
        </UiDropdown>
      </div>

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
            TODO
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

      <div class="form-group">
        <UiInput
          id="time"
          v-model="time"
          type="time"
        />
      </div>

      <div class="form-group">
        <UiAutocomplete
          id="title"
          v-model="title"
          :suggestions="autocompleteSuggestions"
          :placeholder="$t('アイテム名を入力')"
          required
        />
      </div>

      <!-- 備考 -->
      <div class="form-group">
        <textarea
          id="notes"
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
      <div class="album-section">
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

      <div
        v-if="type !== 'todo'"
        class="form-group"
      >
        <label for="amount">{{ $t('金額') }}</label>
        <div class="amount-input-with-calculator">
          <UiInput
            id="amount"
            v-model="amount"
            type="number"
            :min="0"
            :placeholder="$t('金額を入力')"
          />
          <UiButton
            variant="secondary"
            class="calculator-button"
            @click="showCalculator = true"
          >
            <Icon name="mdi:calculator-variant-outline" />
            {{ $t('電卓') }}
          </UiButton>
        </div>
      </div>

      <UiButton
        type="submit"
        variant="primary"
        block
        :disabled="isSubmitting || isMealAiBusy || !title.trim()"
      >
        <Icon name="mdi:plus" />
        {{ $t('追加') }}
      </UiButton>
    </form>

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
  </section>
</template>

<style lang="scss" scoped>
.item-form {
  h2 {
    font-size: 16px;
    font-weight: 600;
    margin-bottom: 16px;
    color: #666;

    // ダークモード対応
    .dark-mode & {
      color: #b0b0b0;
    }

    @media (max-width: 600px) {
      font-size: 14px;
      margin-bottom: 12px;
    }
  }
}

/* プリセット選択 */
.dropdown-icon {
  margin-left: auto;
}

.preset-list {
  .preset-option {
    width: 100%;
    padding: 12px 16px;
    border: none;
    background: none;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.15s ease;
    display: flex;
    align-items: center;
    gap: 12px;

    &:hover {
      background-color: #f5f7fa;

      .dark-mode & {
        background-color: #333;
      }
    }

    &:not(:last-child) {
      border-bottom: 1px solid #e0e0e0;

      .dark-mode & {
        border-color: #444;
      }
    }

    .preset-time {
      display: flex;
      align-items: center;
      gap: 4px;
      font-size: 14px;
      font-weight: 500;
      color: #666;
      min-width: 70px;

      .dark-mode & {
        color: #b0b0b0;
      }
    }

    .preset-title {
      font-size: 14px;
      color: #333;
      flex: 1;

      .dark-mode & {
        color: #e0e0e0;
      }
    }
  }
}

/* 種別選択ボタン */
.type-buttons {
  display: flex;
  gap: 8px;

  .type-btn {
    flex: 1;
    padding: 8px;
    font-size: 12px;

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

.meal-log-form {
  margin-top: 12px;
  padding: 8px;
  background: #f5f7fa;
  border-radius: 8px;

  .dark-mode & {
    background: #2a2a2a;
  }

  .form-row {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
    margin-bottom: 12px;

    @media (max-width: 480px) {
      grid-template-columns: 1fr;
    }
  }

  .form-group {
    margin: 0;

    label {
      display: block;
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
        background: #333;
        border-color: #444;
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
        padding: 6px;
        opacity: 0.9;

        &:hover {
          opacity: 1;
        }
      }
    }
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

/* アルバムセクション */
.album-section {
  margin-bottom: 12px;
  padding: 12px;
  background: #f5f7fa;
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
        background: #333;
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
