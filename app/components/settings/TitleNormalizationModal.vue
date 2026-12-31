<script setup lang="ts">
/**
 * 表記揺れ修正ツールモーダル
 * 月次・年次の支出ランキング等からモーダル形式で表記揺れ修正ツールを呼び出すためのラッパー
 */
import TitleNormalizationTool from '~/components/settings/TitleNormalizationTool.vue'
import type { BulkRenameItemTitlesResult, TitleRenameScope } from '~/utils/titleNormalization'

withDefaults(defineProps<{
  /** 初期選択する対象種別 */
  initialScope?: TitleRenameScope
  /** 初期入力する修正対象タイトル */
  initialSourceTitle?: string
}>(), {
  initialScope: 'expense',
  initialSourceTitle: '',
})

const emit = defineEmits<{
  close: []
  completed: [result: BulkRenameItemTitlesResult]
}>()

const { t } = useI18n()
const settingsStore = useSettingsStore()
</script>

<template>
  <UiModal
    show
    :dark="settingsStore.darkMode"
    :title="t('表記揺れ修正ツール')"
    @close="emit('close')"
  >
    <p class="modal-description">
      {{ t('アイテムのタイトル表記揺れを一括で統一できます。支出ランキングの分散解消やカテゴリ自動補完の精度向上に役立ちます。') }}
    </p>
    <p class="modal-scope-note">
      <Icon name="mdi:information-outline" />
      <span>{{ t('表示中の月・年に限らず、全期間のアイテムが対象になります。') }}</span>
    </p>
    <TitleNormalizationTool
      :initial-scope="initialScope"
      :initial-source-title="initialSourceTitle"
      :show-heading="false"
      nested-modals
      @completed="emit('completed', $event)"
    />
    <template #footer>
      <UiButton
        variant="secondary"
        @click="emit('close')"
      >
        {{ t('閉じる') }}
      </UiButton>
    </template>
  </UiModal>
</template>

<style lang="scss" scoped>
.modal-description {
  margin: 0 0 8px;
  font-size: 14px;
  line-height: 1.5;
  color: #666;

  .dark-mode & {
    color: #b0b0b0;
  }
}

.modal-scope-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 0 0 14px;
  padding: 8px 10px;
  border-radius: 6px;
  background-color: #f5f7fa;
  font-size: 12px;
  line-height: 1.45;
  color: #555;

  .dark-mode & {
    background-color: #1f2228;
    color: #b8c2cc;
  }
}
</style>
