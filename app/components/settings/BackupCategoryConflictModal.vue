<script setup lang="ts">
import type { CategoryConflict, CategoryConflictResolution } from '~/utils/backupData'
import { categoryName } from '~/utils/expenseCategories'
import ExpenseCategoryBadge from '~/components/shared/ExpenseCategoryBadge.vue'

const props = defineProps<{ conflicts: CategoryConflict[] }>()
const emit = defineEmits<{
  close: []
  confirm: [resolutions: CategoryConflictResolution[]]
}>()
const { t } = useI18n()
const settings = useSettingsStore()
const choices = reactive(new Map<string, 'copy' | 'overwrite'>())

function confirm() {
  emit('confirm', props.conflicts.map(conflict => ({
    ...conflict,
    choice: choices.get(conflict.local.id) ?? 'copy',
  })))
}
</script>

<template>
  <UiModal
    show
    :dark="settings.darkMode"
    :title="t('支出カテゴリの取り込み')"
    @close="emit('close')"
  >
    <div class="conflicts">
      <section
        v-for="{ local, incoming } in conflicts"
        :key="local.id"
        class="conflict"
      >
        <div>
          {{ t('現在の定義') }}
          <ExpenseCategoryBadge :category="local" />
        </div>
        <div>
          {{ t('バックアップの定義') }}
          <ExpenseCategoryBadge :category="incoming" />
        </div>
        <UiSelect
          :aria-label="t('支出カテゴリの取り込み方法', { name: categoryName(local, t) })"
          :model-value="choices.get(local.id) ?? 'copy'"
          @update:model-value="choices.set(local.id, $event === 'overwrite' ? 'overwrite' : 'copy')"
        >
          <option value="copy">
            {{ t('別カテゴリとして追加') }}
          </option>
          <option value="overwrite">
            {{ t('バックアップの定義で更新') }}
          </option>
        </UiSelect>
        <p
          v-if="choices.get(local.id) === 'overwrite'"
          role="status"
        >
          {{ t('既存の支出とプリセットの表示にも名称・色・アイコンの変更が反映されます') }}
        </p>
      </section>
    </div>
    <template #footer>
      <UiButton
        variant="secondary"
        @click="emit('close')"
      >
        {{ t('キャンセル') }}
      </UiButton>
      <UiButton @click="confirm">
        {{ t('インポート') }}
      </UiButton>
    </template>
  </UiModal>
</template>

<style lang="scss" scoped>
.conflicts, .conflict {
  display: grid;
  gap: 0.75rem;
}

.conflict + .conflict {
  border-top: 1px solid currentColor;
  padding-top: 0.75rem;
}
</style>
