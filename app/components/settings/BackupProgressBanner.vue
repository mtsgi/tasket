<script setup lang="ts">
/**
 * バックアップ・復元処理の進捗表示バナー
 * 確定進捗（件数・バイト数ベース）と不定進捗（計測不可工程）を明確に区別して表示し、
 * DB反映前のみキャンセルボタンを有効化する。
 */
import type { BackupProgress, BackupStage } from '~/utils/backupCodec'

const props = defineProps<{
  progress: BackupProgress
  canCancel: boolean
}>()

const emit = defineEmits<{
  cancel: []
}>()

const { t } = useI18n()

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const stageLabel = computed(() => {
  const labels: Record<BackupStage, string> = {
    reading: t('データを読み取り中'),
    compressing: t('データを圧縮中'),
    uploading: t('クラウドへアップロード中'),
    saving: t('ファイルを保存中'),
    downloading: t('クラウドからダウンロード中'),
    decompressing: t('圧縮データを解凍中'),
    parsing: t('データを解析中'),
    validating: t('バックアップを検証中'),
    applying: t('データを反映中です（中断できません）'),
  }
  return labels[props.progress.stage]
})

const detailText = computed(() => {
  const p = props.progress
  if (!p.indeterminate && p.totalItems !== undefined && p.processedItems !== undefined) {
    return `${p.processedItems} / ${p.totalItems} (${p.percent ?? 0}%)`
  }
  if (!p.indeterminate && p.totalBytes !== undefined && p.bytesProcessed !== undefined) {
    return `${formatBytes(p.bytesProcessed)} / ${formatBytes(p.totalBytes)} (${p.percent ?? 0}%)`
  }
  if (p.bytesProcessed !== undefined && p.bytesProcessed > 0) {
    return formatBytes(p.bytesProcessed)
  }
  if (p.totalBytes !== undefined && p.totalBytes > 0) {
    return formatBytes(p.totalBytes)
  }
  return ''
})
</script>

<template>
  <div
    class="backup-progress"
    role="status"
    aria-live="polite"
  >
    <div class="progress-header">
      <div class="progress-text">
        <Icon
          name="mdi:loading"
          class="spin-icon"
        />
        <span class="stage-label">{{ stageLabel }}</span>
        <span
          v-if="detailText"
          class="stage-detail"
        >
          {{ detailText }}
        </span>
      </div>
      <UiButton
        variant="secondary"
        size="small"
        :disabled="!canCancel"
        @click="emit('cancel')"
      >
        {{ $t('キャンセル') }}
      </UiButton>
    </div>

    <div
      class="progress-track"
      role="progressbar"
      :aria-valuenow="progress.indeterminate ? undefined : (progress.percent ?? 0)"
      aria-valuemin="0"
      aria-valuemax="100"
    >
      <div
        class="progress-fill"
        :class="{ indeterminate: progress.indeterminate }"
        :style="progress.indeterminate ? undefined : { width: `${progress.percent ?? 0}%` }"
      />
    </div>
  </div>
</template>

<style lang="scss" scoped>
.backup-progress {
  padding: 12px;
  border-radius: 8px;
  background-color: rgba(74, 144, 217, 0.08);
  border: 1px solid rgba(74, 144, 217, 0.3);
  margin-bottom: 12px;

  .dark-mode & {
    background-color: rgba(74, 144, 217, 0.14);
    border-color: rgba(74, 144, 217, 0.45);
  }
}

.progress-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}

.progress-text {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: #333;
  flex: 1;
  min-width: 0;
  flex-wrap: wrap;

  .dark-mode & {
    color: #e0e0e0;
  }
}

.stage-label {
  font-weight: 500;
}

.stage-detail {
  font-size: 12px;
  color: #666;

  .dark-mode & {
    color: #b0b0b0;
  }
}

.spin-icon {
  color: #4a90d9;
  animation: backup-spin 1s linear infinite;
  flex-shrink: 0;
}

.progress-track {
  width: 100%;
  height: 6px;
  border-radius: 3px;
  background-color: rgba(74, 144, 217, 0.2);
  overflow: hidden;
  position: relative;
}

.progress-fill {
  height: 100%;
  background-color: #4a90d9;
  border-radius: 3px;
  transition: width 0.2s ease;

  &.indeterminate {
    width: 35%;
    position: absolute;
    left: 0;
    animation: backup-indeterminate 1.4s ease-in-out infinite;
  }
}

@keyframes backup-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

@keyframes backup-indeterminate {
  0% {
    left: -35%;
  }
  50% {
    left: 45%;
  }
  100% {
    left: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .spin-icon,
  .progress-fill.indeterminate {
    animation: none;
  }
}
</style>
