<script setup lang="ts">
/**
 * 表記揺れ修正ツールコンポーネント
 * - 修正対象・修正後タイトルの両方でオートコンプリートを提供
 * - 種別（すべて / TODO / 支出 / 収入）ごとのリアルタイム件数カウント表示
 * - 実行前確認ダイアログ＋IndexedDB 単一トランザクション更新＋完了トースト通知
 * - 支出カテゴリ一括分類モーダルとのシームレスな連携
 */
import ExpenseBulkCategoryModal from '~/components/settings/ExpenseBulkCategoryModal.vue'
import {
  countItemsByTitle,
  getMatchingTitleItems,
  getTargetTitleSuggestions,
  hasExpenseCategoryMismatch,
  normalizeTargetTitle,
  TitleNormalizationError,
  type BulkRenameItemTitlesResult,
  type TitleCountsByType,
  type TitleRenameScope,
} from '~/utils/titleNormalization'

interface PendingRenameChange {
  sourceTitle: string
  targetTitle: string
  scope: TitleRenameScope
  expectedIds: string[]
  sourceCounts: TitleCountsByType
  existingTargetCount: number
}

const props = withDefaults(defineProps<{
  /** 初期選択する対象種別 */
  initialScope?: TitleRenameScope
  /** 初期入力する修正対象タイトル */
  initialSourceTitle?: string
  /** 親がモーダルの場合に確認ダイアログを前面表示する */
  nestedModals?: boolean
  /** セクション見出しを表示するか（設定画面直接配置時は true、モーダル内は false） */
  showHeading?: boolean
}>(), {
  initialScope: 'all',
  initialSourceTitle: '',
  nestedModals: false,
  showHeading: true,
})

const emit = defineEmits<{
  completed: [result: BulkRenameItemTitlesResult]
}>()

const { t } = useI18n()
const itemsStore = useItemsStore()
const settingsStore = useSettingsStore()

const scope = ref<TitleRenameScope>(props.initialScope)
const sourceTitle = ref(props.initialSourceTitle)
const targetTitle = ref('')
const busy = ref(false)
const errorMessage = ref('')
const pendingChange = ref<PendingRenameChange | null>(null)
const toastMessage = ref<string | null>(null)
const bulkCategoryTitle = ref<string | undefined>(undefined)
const lastMergedExpenseTitle = ref<string | null>(null)

let toastTimer: ReturnType<typeof setTimeout> | undefined

const sourceInputId = useId()
const targetInputId = useId()

watch(() => props.initialScope, (nextScope) => {
  scope.value = nextScope
})

watch(() => props.initialSourceTitle, (nextTitle) => {
  sourceTitle.value = nextTitle
})

// 条件を変更した際は過去のエラー表示をクリアする
watch([scope, sourceTitle, targetTitle], () => {
  if (errorMessage.value) {
    errorMessage.value = ''
  }
})

onMounted(() => {
  void itemsStore.fetchItems()
})

onBeforeUnmount(() => {
  clearTimeout(toastTimer)
})

// 対象種別の選択肢一覧
const scopeOptions = computed<Array<{ value: TitleRenameScope, label: string }>>(() => [
  { value: 'all', label: t('すべて') },
  { value: 'todo', label: t('TODO') },
  { value: 'expense', label: t('支出') },
  { value: 'income', label: t('収入') },
])

// 選択中スコープに応じたオートコンプリート候補（出現回数降順・最新日時降順）
const titleSuggestions = computed(() => itemsStore.getUniqueItemTitlesByScope(scope.value))

// 修正後タイトル用の候補（trim 後の重複と sourceTitle と完全一致する候補を除外）
const targetTitleSuggestions = computed(() =>
  getTargetTitleSuggestions(titleSuggestions.value, sourceTitle.value),
)

// 正規化済みの修正後タイトル
const normalizedTargetTitle = computed(() => normalizeTargetTitle(targetTitle.value))

// 修正対象タイトルに一致するアイテム一覧（リアルタイム）
const matchedItems = computed(() => getMatchingTitleItems(itemsStore.items, sourceTitle.value, scope.value))

// 修正対象タイトルの件数および種別内訳（リアルタイム）
const sourceCounts = computed(() => countItemsByTitle(itemsStore.items, sourceTitle.value, scope.value))

// 修正後タイトルの既存一致アイテムおよび件数（リアルタイム）
const existingTargetItems = computed(() =>
  normalizedTargetTitle.value.length > 0
    ? getMatchingTitleItems(itemsStore.items, normalizedTargetTitle.value, scope.value)
    : [],
)
const targetExistingCounts = computed(() => countItemsByTitle(itemsStore.items, normalizedTargetTitle.value, scope.value))

// 同一タイトル判定
const isSameTitle = computed(() =>
  sourceTitle.value.length > 0
  && normalizedTargetTitle.value.length > 0
  && sourceTitle.value === normalizedTargetTitle.value,
)

// 空白のみの修正後タイトル判定
const isBlankTargetOnly = computed(() =>
  targetTitle.value.length > 0 && normalizedTargetTitle.value.length === 0,
)

// 統合後の見込み合計件数
const mergedTotalCount = computed(() => {
  if (sourceCounts.value.total === 0 || normalizedTargetTitle.value.length === 0 || isSameTitle.value) {
    return null
  }
  return sourceCounts.value.total + targetExistingCounts.value.total
})

// 変更確認へ進めるかどうかの判定
const canOpenConfirmation = computed(() =>
  !busy.value
  && sourceTitle.value.length > 0
  && normalizedTargetTitle.value.length > 0
  && !isSameTitle.value
  && sourceCounts.value.total > 0,
)

// 修正対象と修正後の入れ替えが可能か
const canSwapTitles = computed(() =>
  !busy.value && (sourceTitle.value.length > 0 || targetTitle.value.length > 0),
)

// 実行前（入力中）の支出カテゴリ混在・未分類の事前案内フラグ（ボタンは出さずテキスト案内のみ）
const hasPreMergeExpenseCategoryHint = computed(() => {
  if (sourceCounts.value.expense === 0 || normalizedTargetTitle.value.length === 0 || isSameTitle.value) {
    return false
  }
  return hasExpenseCategoryMismatch(matchedItems.value, existingTargetItems.value)
})

// 一括タイトル変更の実行完了後に「支出の一括分類」ボタンを表示すべきタイトル
// 対象種別を todo / income へ切り替えた場合は支出向け案内を非表示にする
const completedBulkCategoryTitle = computed<string | null>(() => {
  if (!lastMergedExpenseTitle.value || (scope.value !== 'all' && scope.value !== 'expense')) {
    return null
  }
  const mergedExpenses = getMatchingTitleItems(itemsStore.items, lastMergedExpenseTitle.value, 'expense')
  return hasExpenseCategoryMismatch(mergedExpenses, []) ? lastMergedExpenseTitle.value : null
})

// 支出カテゴリ案内ボックスの表示有無
const showExpenseCategoryHint = computed(() =>
  hasPreMergeExpenseCategoryHint.value || Boolean(completedBulkCategoryTitle.value),
)

/** スコープ値の表示用ラベルを返す */
function getScopeLabel(targetScope: TitleRenameScope): string {
  switch (targetScope) {
    case 'todo':
      return t('TODO')
    case 'expense':
      return t('支出')
    case 'income':
      return t('収入')
    default:
      return t('すべて')
  }
}

/** 種別内訳ラベル配列を生成する */
function getTypeBreakdownChips(counts: TitleCountsByType): string[] {
  const chips: string[] = []
  if (counts.todo > 0) chips.push(`${t('TODO')}: ${counts.todo}`)
  if (counts.expense > 0) chips.push(`${t('支出')}: ${counts.expense}`)
  if (counts.income > 0) chips.push(`${t('収入')}: ${counts.income}`)
  return chips
}

/** 修正対象と修正後のタイトルを入れ替える */
function swapTitles() {
  if (!canSwapTitles.value) return
  const prevSource = sourceTitle.value
  sourceTitle.value = targetTitle.value
  targetTitle.value = prevSource
  errorMessage.value = ''
}

/** 完了トーストを表示（4秒後に自動消去） */
function showToast(message: string) {
  toastMessage.value = message
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastMessage.value = null
  }, 4000)
}

/** トーストを閉じる */
function dismissToast() {
  clearTimeout(toastTimer)
  toastMessage.value = null
}

/** 確認ダイアログを開く（この時点の対象IDスナップショットを固定） */
function openConfirmation() {
  if (!canOpenConfirmation.value) return
  errorMessage.value = ''
  pendingChange.value = {
    sourceTitle: sourceTitle.value,
    targetTitle: normalizedTargetTitle.value,
    scope: scope.value,
    expectedIds: matchedItems.value.map(item => item.id),
    sourceCounts: { ...sourceCounts.value },
    existingTargetCount: targetExistingCounts.value.total,
  }
}

/** 確認ダイアログを閉じる */
function closeConfirmation() {
  if (busy.value) return
  pendingChange.value = null
}

/** 一括タイトル変更を実行 */
async function executeBulkRename() {
  const change = pendingChange.value
  if (!change || busy.value) return

  busy.value = true
  errorMessage.value = ''
  try {
    const result = await itemsStore.bulkRenameTitles({
      sourceTitle: change.sourceTitle,
      targetTitle: change.targetTitle,
      scope: change.scope,
      expectedIds: change.expectedIds,
    })

    pendingChange.value = null
    sourceTitle.value = ''
    targetTitle.value = ''
    lastMergedExpenseTitle.value = change.sourceCounts.expense > 0 ? result.targetTitle : null

    showToast(
      t('{count}件のタイトルを「{from}」から「{to}」に変更しました', {
        count: result.updatedCount,
        from: result.sourceTitle,
        to: result.targetTitle,
      }),
    )
    emit('completed', result)
  }
  catch (cause) {
    pendingChange.value = null
    if (cause instanceof TitleNormalizationError) {
      errorMessage.value = t(cause.i18nKey)
      if (cause.code === 'CONCURRENT_TARGETS_CHANGED' || cause.code === 'NO_MATCHING_ITEMS') {
        await itemsStore.fetchItems({ force: true })
      }
    }
    else {
      errorMessage.value = t('タイトルの一括変更に失敗しました')
    }
  }
  finally {
    busy.value = false
  }
}

/** 支出の一括分類モーダルを開く */
function openBulkCategoryModal(title: string) {
  bulkCategoryTitle.value = title
}
</script>

<template>
  <div class="title-normalization-tool">
    <template v-if="showHeading">
      <h2 class="tool-heading">
        <Icon name="mdi:find-replace" />
        {{ t('表記揺れ修正ツール') }}
      </h2>
      <p class="tool-description">
        {{ t('アイテムのタイトル表記揺れを一括で統一できます。支出ランキングの分散解消やカテゴリ自動補完の精度向上に役立ちます。') }}
      </p>
    </template>

    <form
      class="tool-form"
      @submit.prevent="openConfirmation"
    >
      <!-- 対象種別フィルタ -->
      <div class="form-field">
        <span class="field-label">{{ t('対象種別') }}</span>
        <div
          class="scope-selector"
          role="group"
          :aria-label="t('対象種別')"
        >
          <button
            v-for="option in scopeOptions"
            :key="option.value"
            type="button"
            class="scope-pill"
            :class="{ active: scope === option.value }"
            :aria-pressed="scope === option.value"
            :disabled="busy"
            @click="scope = option.value"
          >
            {{ option.label }}
          </button>
        </div>
      </div>

      <!-- 修正対象タイトル -->
      <div class="form-field">
        <label
          :for="sourceInputId"
          class="field-label"
        >
          {{ t('修正対象タイトル') }}
        </label>
        <UiAutocomplete
          :id="sourceInputId"
          v-model="sourceTitle"
          :suggestions="titleSuggestions"
          :placeholder="t('変更前のタイトルを入力・選択')"
          :disabled="busy"
        />
        <div
          class="count-row"
          data-testid="source-count"
        >
          <span
            class="count-badge"
            :class="{ 'count-badge--active': sourceCounts.total > 0 }"
          >
            {{ t('変更対象: {count}件', { count: sourceCounts.total }) }}
          </span>
          <span
            v-for="chip in scope === 'all' ? getTypeBreakdownChips(sourceCounts) : []"
            :key="chip"
            class="breakdown-chip"
          >
            {{ chip }}
          </span>
        </div>
      </div>

      <!-- 入れ替えボタン -->
      <div class="swap-row">
        <UiButton
          variant="secondary"
          icon
          :disabled="!canSwapTitles"
          :aria-label="t('タイトルを入れ替える')"
          @click="swapTitles"
        >
          <Icon name="mdi:swap-vertical" />
        </UiButton>
      </div>

      <!-- 修正後タイトル -->
      <div class="form-field">
        <label
          :for="targetInputId"
          class="field-label"
        >
          {{ t('修正後タイトル') }}
        </label>
        <UiAutocomplete
          :id="targetInputId"
          v-model="targetTitle"
          :suggestions="targetTitleSuggestions"
          :placeholder="t('統一後のタイトルを入力・選択')"
          :disabled="busy"
        />
        <div
          class="count-row"
          data-testid="target-existing-count"
        >
          <span class="count-badge">
            {{ t('既存の該当件数: {count}件', { count: targetExistingCounts.total }) }}
          </span>
          <span
            v-if="mergedTotalCount !== null"
            class="count-badge count-badge--merged"
            data-testid="merged-total-count"
          >
            {{ t('統合後の合計: {count}件', { count: mergedTotalCount }) }}
          </span>
        </div>
      </div>

      <!-- 入力バリデーションヒント -->
      <p
        v-if="isSameTitle"
        class="validation-hint"
        role="status"
      >
        <Icon name="mdi:information-outline" />
        <span>{{ t('修正対象と修正後に同じタイトルが指定されています') }}</span>
      </p>
      <p
        v-else-if="isBlankTargetOnly"
        class="validation-hint"
        role="status"
      >
        <Icon name="mdi:information-outline" />
        <span>{{ t('修正後のタイトルを入力してください') }}</span>
      </p>

      <!-- 既存データ保持・支出カテゴリ連携の案内 -->
      <div class="info-banner">
        <Icon name="mdi:shield-check-outline" />
        <span>{{ t('金額・支出カテゴリ・メモ・写真・予定日時などの既存データはすべて保持されます') }}</span>
      </div>

      <div
        v-if="showExpenseCategoryHint"
        class="category-hint-box"
        data-testid="expense-category-hint"
      >
        <p class="category-hint-text">
          <Icon name="mdi:tag-outline" />
          <span>{{ t('統合後の支出に複数のカテゴリまたは未分類が混在します。カテゴリを揃えたい場合は「支出の一括分類」をご利用ください。') }}</span>
        </p>
        <UiButton
          v-if="completedBulkCategoryTitle"
          variant="secondary"
          :disabled="busy"
          data-testid="open-bulk-category-btn"
          @click="openBulkCategoryModal(completedBulkCategoryTitle)"
        >
          <Icon name="mdi:tag-multiple-outline" />
          {{ t('「{title}」のカテゴリを一括分類', { title: completedBulkCategoryTitle }) }}
        </UiButton>
      </div>

      <!-- エラー表示 -->
      <p
        v-if="errorMessage"
        class="error-banner"
        role="alert"
      >
        <Icon name="mdi:alert-circle-outline" />
        <span>{{ errorMessage }}</span>
      </p>

      <!-- 確認ボタン -->
      <div class="form-actions">
        <UiButton
          type="submit"
          variant="primary"
          block
          :disabled="!canOpenConfirmation"
        >
          <Icon name="mdi:check-all" />
          {{ t('変更内容を確認') }}
        </UiButton>
      </div>
    </form>

    <!-- 実行前確認ダイアログ -->
    <UiModal
      :show="Boolean(pendingChange)"
      :dark="settingsStore.darkMode"
      :nested="nestedModals"
      :title="t('タイトル一括変更の確認')"
      @close="closeConfirmation"
    >
      <div
        v-if="pendingChange"
        class="confirm-content"
      >
        <p class="confirm-main-message">
          {{ t('{count}件のタイトルを「{from}」→「{to}」に変更しますか？', {
            count: pendingChange.expectedIds.length,
            from: pendingChange.sourceTitle,
            to: pendingChange.targetTitle,
          }) }}
        </p>

        <div class="confirm-meta">
          <p class="confirm-meta-line">
            {{ t('この操作は取り消せません。対象種別: {scope}', {
              scope: getScopeLabel(pendingChange.scope),
            }) }}
          </p>
          <div
            v-if="pendingChange.scope === 'all'"
            class="confirm-breakdown"
          >
            <span
              v-for="chip in getTypeBreakdownChips(pendingChange.sourceCounts)"
              :key="chip"
              class="breakdown-chip"
            >
              {{ chip }}
            </span>
          </div>
          <p
            v-if="pendingChange.existingTargetCount > 0"
            class="confirm-meta-line"
          >
            {{ t('統合後の合計: {count}件', {
              count: pendingChange.expectedIds.length + pendingChange.existingTargetCount,
            }) }}
          </p>
        </div>
      </div>

      <template #footer>
        <UiButton
          variant="secondary"
          :disabled="busy"
          @click="closeConfirmation"
        >
          {{ t('キャンセル') }}
        </UiButton>
        <UiButton
          variant="primary"
          :disabled="busy"
          data-testid="confirm-bulk-rename-btn"
          @click="executeBulkRename"
        >
          {{ busy ? t('変更中...') : t('一括変更を実行') }}
        </UiButton>
      </template>
    </UiModal>

    <!-- 支出の一括分類モーダル連携 -->
    <ExpenseBulkCategoryModal
      v-if="bulkCategoryTitle !== undefined"
      :initial-title="bulkCategoryTitle"
      :nested="nestedModals"
      @close="bulkCategoryTitle = undefined"
    />

    <!-- 完了トースト通知 -->
    <Teleport to="body">
      <Transition name="toast">
        <div
          v-if="toastMessage"
          class="title-normalization-toast"
          :class="{ 'dark-mode': settingsStore.darkMode }"
          role="status"
          aria-live="polite"
          data-testid="title-normalization-toast"
        >
          <Icon
            name="mdi:check-circle"
            class="toast-icon"
          />
          <span class="toast-message">{{ toastMessage }}</span>
          <button
            type="button"
            class="toast-close"
            :aria-label="t('閉じる')"
            @click="dismissToast"
          >
            <Icon name="mdi:close" />
          </button>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style lang="scss" scoped>
.tool-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 16px;
  font-weight: 600;
  color: #666;
  margin-bottom: 12px;

  .dark-mode & {
    color: #b0b0b0;
  }
}

.tool-description {
  font-size: 14px;
  color: #666;
  margin-bottom: 16px;
  line-height: 1.5;

  .dark-mode & {
    color: #b0b0b0;
  }
}

.tool-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.form-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  font-size: 14px;
  font-weight: 500;
  color: #444;

  .dark-mode & {
    color: #d0d0d0;
  }
}

.scope-selector {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;

  @media (max-width: 480px) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.scope-pill {
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid #dcdcdc;
  border-radius: 8px;
  background-color: #fff;
  color: #444;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.15s ease;

  &:hover:not(:disabled) {
    background-color: #f5f7fa;
    border-color: #c5d6ea;
  }

  &.active {
    background-color: #4a90d9;
    border-color: #4a90d9;
    color: #fff;
  }

  &:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .dark-mode & {
    background-color: #2a2a2a;
    border-color: #444;
    color: #d0d0d0;

    &:hover:not(:disabled) {
      background-color: #333;
    }

    &.active {
      background-color: #4a90d9;
      border-color: #4a90d9;
      color: #fff;
    }
  }
}

.count-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.count-badge {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  background-color: #f1f4f8;
  color: #555;

  &--active {
    background-color: #e3f0fc;
    color: #1f5fa0;
  }

  &--merged {
    background-color: #e8f5e9;
    color: #2e7d32;
  }

  .dark-mode & {
    background-color: #333;
    color: #ccc;

    &--active {
      background-color: rgba(74, 144, 217, 0.25);
      color: #90c4f8;
    }

    &--merged {
      background-color: rgba(76, 175, 80, 0.22);
      color: #81c784;
    }
  }
}

.breakdown-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  background-color: #f7f7f7;
  color: #666;
  border: 1px solid #e6e6e6;

  .dark-mode & {
    background-color: #252525;
    border-color: #444;
    color: #b5b5b5;
  }
}

.swap-row {
  display: flex;
  justify-content: center;
  margin: -4px 0;
}

.validation-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 13px;
  color: #b26a00;

  .dark-mode & {
    color: #ffb74d;
  }
}

.info-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background-color: #f5f7fa;
  color: #555;
  font-size: 13px;
  line-height: 1.45;

  .dark-mode & {
    background-color: #252930;
    color: #b8c2cc;
  }
}

.category-hint-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid #d5e3f3;
  background-color: #f3f8fe;

  .dark-mode & {
    border-color: #36506b;
    background-color: rgba(74, 144, 217, 0.12);
  }
}

.category-hint-text {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 0;
  font-size: 13px;
  line-height: 1.45;
  color: #2d557f;

  .dark-mode & {
    color: #a7cdf5;
  }
}

.error-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background-color: #fdecea;
  color: #b71c1c;
  font-size: 13px;
  line-height: 1.45;

  .dark-mode & {
    background-color: rgba(244, 67, 54, 0.18);
    color: #ef9a9a;
  }
}

.form-actions {
  margin-top: 4px;
}

.confirm-content {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.confirm-main-message {
  margin: 0;
  font-size: 15px;
  font-weight: 500;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.confirm-meta {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background-color: #f5f7fa;

  .dark-mode & {
    background-color: #1f2228;
  }
}

.confirm-meta-line {
  margin: 0;
  font-size: 13px;
  color: #555;

  .dark-mode & {
    color: #bbb;
  }
}

.confirm-breakdown {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.title-normalization-toast {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 1200;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: min(440px, calc(100vw - 32px));
  padding: 12px 14px;
  border-radius: 10px;
  background-color: #1f7a44;
  color: #fff;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.22);
  font-size: 14px;
  line-height: 1.4;

  &.dark-mode {
    background-color: #256840;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
  }

  @media (max-width: 600px) {
    left: 16px;
    right: 16px;
    bottom: calc(16px + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)));
    max-width: none;
  }
}

.toast-icon {
  flex-shrink: 0;
  font-size: 20px;
}

.toast-message {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.toast-close {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  padding: 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #fff;
  cursor: pointer;

  &:hover {
    background-color: rgba(255, 255, 255, 0.16);
  }
}

.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(10px);
}
</style>
