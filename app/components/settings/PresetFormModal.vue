<script setup lang="ts">
/**
 * プリセット追加/編集モーダルコンポーネント
 * プリセットの作成と編集を行うためのフォームを提供
 */
import type { ItemType, Preset, ScheduleMode } from '~/types/item'
import ExpenseCategorySelect from '~/components/shared/ExpenseCategorySelect.vue'

const props = defineProps<{
  show: boolean
  preset?: Preset | null
}>()

const emit = defineEmits<{
  close: []
  save: [data: {
    title: string
    schedule_mode: ScheduleMode
    time: string | null
    type: ItemType
    amount: number
    notes: string
    categoryId?: string
  }]
}>()

// フォームの状態
const title = ref('')
const scheduleMode = ref<ScheduleMode>('datetime')
const time = ref('12:00')
const type = ref<ItemType>('todo')
const amount = ref(0)
const notes = ref('')
const category = ref('')
const settings = useSettingsStore()

// プリセットが渡された場合は編集モード
const isEditMode = computed(() => !!props.preset)

// モーダルが開かれたときにプリセットの値をフォームに反映
watch(() => props.show, (show) => {
  if (show) {
    category.value = props.preset?.categoryId ?? ''
    if (props.preset) {
      // 編集モード：プリセットの値をフォームに設定
      title.value = props.preset.title
      type.value = props.preset.type
      scheduleMode.value = props.preset.schedule_mode
      time.value = props.preset.schedule_mode === 'datetime' ? props.preset.time : '12:00'
      amount.value = props.preset.amount
      notes.value = props.preset.notes
    }
    else {
      // 新規作成モード：フォームをリセット
      title.value = ''
      scheduleMode.value = 'datetime'
      time.value = '12:00'
      type.value = 'todo'
      amount.value = 0
      notes.value = ''
    }
  }
})

/**
 * アイテム種別を選択
 */
function selectType(newType: ItemType) {
  type.value = newType
  if (newType !== 'todo') {
    scheduleMode.value = 'datetime'
  }
}

function selectScheduleMode(mode: ScheduleMode) {
  if (type.value !== 'todo' && mode !== 'datetime') return
  scheduleMode.value = mode
}

/**
 * フォーム送信処理
 */
function handleSubmit() {
  if (!title.value.trim()) return
  const resolvedMode: ScheduleMode = type.value === 'todo' ? scheduleMode.value : 'datetime'

  emit('save', {
    title: title.value.trim(),
    schedule_mode: resolvedMode,
    time: resolvedMode === 'datetime' ? time.value : null,
    type: type.value,
    amount: type.value === 'todo' ? 0 : amount.value,
    notes: notes.value.trim(),
    ...(type.value === 'expense' && (category.value !== (props.preset?.categoryId ?? '') || !props.preset)
      ? { categoryId: category.value || undefined }
      : {}),
  })
}

/**
 * モーダルを閉じる
 */
function handleClose() {
  emit('close')
}
</script>

<template>
  <UiModal
    :show="show"
    :dark="settings.darkMode"
    :title="isEditMode ? $t('プリセットを編集') : $t('新規プリセット')"
    @close="handleClose"
  >
    <form
      class="preset-form"
      @submit.prevent="handleSubmit"
    >
      <!-- 種別選択ボタン -->
      <div class="form-group">
        <label>{{ $t('種別') }}</label>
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

      <!-- 予定状態（TODOプリセットのみ3状態） -->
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
            {{ $t('時刻指定') }}
          </UiButton>
        </div>
      </div>

      <!-- 時刻（時刻指定または支出・収入のみ表示） -->
      <div
        v-if="scheduleMode === 'datetime' || type !== 'todo'"
        class="form-group"
      >
        <label for="preset-time">{{ $t('時刻') }}</label>
        <UiInput
          id="preset-time"
          v-model="time"
          type="time"
          required
        />
      </div>

      <!-- タイトル -->
      <div class="form-group">
        <label for="preset-title">{{ $t('タイトル') }}</label>
        <UiInput
          id="preset-title"
          v-model="title"
          type="text"
          :placeholder="$t('例: 昼食、買い物、給料')"
          required
        />
      </div>

      <!-- 金額（収入・支出のみ） -->
      <div
        v-if="type !== 'todo'"
        class="form-group"
      >
        <label for="preset-amount">{{ $t('金額') }}</label>
        <UiInput
          id="preset-amount"
          v-model="amount"
          type="number"
          :min="0"
          :placeholder="$t('金額を入力')"
        />
      </div>

      <!-- 備考 -->
      <ExpenseCategorySelect
        v-if="type === 'expense'"
        v-model="category"
        class="form-group"
      />

      <div class="form-group">
        <label for="preset-notes">{{ $t('備考（任意）') }}</label>
        <textarea
          id="preset-notes"
          v-model="notes"
          class="form-control textarea"
          :placeholder="$t('備考を入力')"
          rows="2"
        />
      </div>

      <!-- ボタン -->
      <div class="form-actions">
        <UiButton
          variant="secondary"
          @click="handleClose"
        >
          {{ $t('キャンセル') }}
        </UiButton>
        <UiButton
          type="submit"
          variant="primary"
          :disabled="!title.trim()"
        >
          <Icon :name="isEditMode ? 'mdi:check' : 'mdi:plus'" />
          {{ isEditMode ? $t('更新') : $t('作成') }}
        </UiButton>
      </div>
    </form>
  </UiModal>
</template>

<style lang="scss" scoped>
.preset-form {
  .form-group {
    margin-bottom: 16px;

    label {
      display: block;
      font-size: 14px;
      font-weight: 500;
      margin-bottom: 8px;
      color: #666;

      // ダークモード対応
      .dark-mode & {
        color: #b0b0b0;
      }
    }
  }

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

  /* 備考テキストエリア */
  .textarea {
    width: 100%;
    padding: 8px 12px;
    border: 1px solid #e0e0e0;
    border-radius: 4px;
    font-size: 14px;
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

  /* フォームアクション */
  .form-actions {
    display: flex;
    gap: 12px;
    margin-top: 24px;

    button {
      flex: 1;
    }
  }
}
</style>
