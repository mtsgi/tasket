<script setup lang="ts">
/**
 * メニュー画面
 * アプリ設定、データ管理（エクスポート・インポート）、日課管理、権利表記を提供します。
 */
import RoutineManager from '~/components/shared/RoutineManager.vue'
import PWAInstallSection from '~/components/shared/PWAInstallSection.vue'
import CloudBackupManager from '~/components/settings/CloudBackupManager.vue'
import BackupProgressBanner from '~/components/settings/BackupProgressBanner.vue'
import { loadSampleData } from '~/utils/sampleData'
import { isNativeApp } from '~/utils/healthConnect'
import { useRouter } from 'vue-router'
import { DailyActivityParseError } from '~/utils/streak'
import {
  applyBackupData,
  BackupCategoryConflictError,
  getBackupCategoryConflicts,
  prepareBackupData,
  releasePreparedBackupReferences,
} from '~/utils/backupData'
import type { CategoryConflict, CategoryConflictResolution } from '~/utils/backupData'
import {
  BackupCodecError,
  decodeBackupBlob,
  isBackupAbortError,
  isGzipCompressionSupported,
  throwIfAborted,
  yieldToEventLoop,
  type BackupFormat,
  type BackupProgress,
} from '~/utils/backupCodec'
import { isCloudTimeoutError } from '~/utils/cloudAdapters/httpRetry'
import { BackupBusyError, runWithBackupLock } from '~/utils/backupLock'
import { exportLocalBackup } from '~/utils/localBackupExport'
import { ExpenseCategoryError } from '~/utils/expenseCategories'
import { ItemScheduleError } from '~/utils/itemSchedule'
import BackupCategoryConflictModal from '~/components/settings/BackupCategoryConflictModal.vue'
import { deleteDB, getItemsCount, getUnscheduledPendingTodoCountFromDB } from '~/utils/db'
import { useStreakStore } from '~/stores/streak'

const itemsStore = useItemsStore()
const routinesStore = useRoutinesStore()
const dayTitlesStore = useDayTitlesStore()
const presetsStore = usePresetsStore()
const categoryStore = useExpenseCategoriesStore()
const healthDataStore = useHealthDataStore()
const cloudBackupStore = useCloudBackupStore()
const tutorialStore = useTutorialStore()
const settingsStore = useSettingsStore()
const lockStore = useLockStore()
const streakStore = useStreakStore()
const { t } = useI18n()
const router = useRouter()
const isNative = isNativeApp()

// ファイル入力用ref
const fileInputRef = ref<HTMLInputElement | null>(null)

// gzip圧縮サポート判定と既定エクスポート形式（対応環境では圧縮JSONを推奨・既定）
const gzipSupported = ref(true)
const exportFormat = ref<BackupFormat>('gzip')

// アイテム件数（メニュー画面で写真全量をメモリ展開せずに判定するため軽量カウントを使用）
const existingItemsCount = ref(0)
const unscheduledPendingTodoCount = ref(0)

// ローカルバックアップ操作状態
const isExporting = ref(false)
const isImporting = ref(false)
const localProgress = ref<BackupProgress | null>(null)
const canCancelLocal = ref(false)
let localAbortController: AbortController | null = null

const categoryConflicts = shallowRef<CategoryConflict[] | null>(null)
let resolveCategoryConflicts: ((value: CategoryConflictResolution[] | null) => void) | undefined

function chooseCategoryConflicts(conflicts: CategoryConflict[]) {
  categoryConflicts.value = conflicts
  return new Promise<CategoryConflictResolution[] | null>((resolve) => {
    resolveCategoryConflicts = resolve
  })
}

function finishCategoryConflicts(resolutions: CategoryConflictResolution[] | null) {
  resolveCategoryConflicts?.(resolutions)
  resolveCategoryConflicts = undefined
  categoryConflicts.value = null
}

function cancelLocalOperation() {
  if (!canCancelLocal.value) return
  localAbortController?.abort()
}

function attachBeforeUnloadGuard(): () => void {
  if (typeof window === 'undefined') return () => {}
  const handler = (event: BeforeUnloadEvent) => {
    event.preventDefault()
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', handler)
  return () => {
    window.removeEventListener('beforeunload', handler)
  }
}

onBeforeUnmount(() => {
  if (canCancelLocal.value) {
    localAbortController?.abort()
  }
  finishCategoryConflicts(null)
})

// データ削除処理中フラグ
const isClearingData = ref(false)

// サンプルデータ追加中フラグ
const isLoadingSampleData = ref(false)

// ローカル・クラウド横断の多重操作防止フラグ
const isAnyBackupBusy = computed(() =>
  isExporting.value
  || isImporting.value
  || isClearingData.value
  || cloudBackupStore.isOperating
  || streakStore.isAutoCheckInSuspended,
)

// 通知メッセージ
const notification = ref<{ type: 'success' | 'error', message: string } | null>(null)
let notificationTimer: ReturnType<typeof setTimeout> | undefined

/**
 * チュートリアルを開始
 */
function openTutorial() {
  tutorialStore.startTutorial()
}

/**
 * 通知を表示
 */
function showNotification(type: 'success' | 'error', message: string) {
  notification.value = { type, message }
  clearTimeout(notificationTimer)
  notificationTimer = setTimeout(() => {
    notification.value = null
  }, 4000)
}

function formatBackupError(error: unknown, fallbackKey: string): string {
  if (error instanceof BackupBusyError) return t(error.i18nKey)
  if (isCloudTimeoutError(error)) return t(error.i18nKey)
  if (error instanceof BackupCodecError) return t(error.i18nKey)
  if (error instanceof DailyActivityParseError || error instanceof ExpenseCategoryError || error instanceof ItemScheduleError) {
    return t(error.i18nKey)
  }
  if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    return t('端末の保存容量が不足しています')
  }
  if (isBackupAbortError(error)) {
    return t('処理がキャンセルされました')
  }
  return error instanceof Error ? error.message : t(fallbackKey)
}

async function refreshItemsCount() {
  try {
    const [total, unscheduled] = await Promise.all([
      getItemsCount(),
      getUnscheduledPendingTodoCountFromDB(),
    ])
    existingItemsCount.value = total
    unscheduledPendingTodoCount.value = unscheduled
  }
  catch {
    existingItemsCount.value = itemsStore.items.length
    unscheduledPendingTodoCount.value = itemsStore.unscheduledPendingTodoCount
  }
}

/**
 * データをエクスポート（既定: gzip圧縮JSON .json.gz / 切替: 非圧縮JSON .json）
 */
async function exportData() {
  if (isAnyBackupBusy.value) return

  const controller = new AbortController()
  localAbortController = controller
  isExporting.value = true
  canCancelLocal.value = true
  localProgress.value = { stage: 'reading', indeterminate: true }

  try {
    const result = await runWithBackupLock('local-export', async () => {
      return await exportLocalBackup({
        preferredFormat: exportFormat.value,
        signal: controller.signal,
        onProgress: (progress) => {
          localProgress.value = progress
        },
      })
    })

    if (result.fellBackFromGzip) {
      showNotification('success', t('このブラウザは圧縮に非対応のため非圧縮JSONでエクスポートしました'))
    }
    else {
      showNotification('success', t('データのエクスポートが完了しました'))
    }
  }
  catch (error) {
    showNotification('error', formatBackupError(error, 'エクスポートに失敗しました'))
  }
  finally {
    localAbortController = null
    isExporting.value = false
    canCancelLocal.value = false
    localProgress.value = null
  }
}

/**
 * インポートファイル選択ダイアログを開く
 */
function openImportDialog() {
  if (isAnyBackupBusy.value) return
  fileInputRef.value?.click()
}

/**
 * バックアップファイル（.json.gz / .json）からデータをインポート
 */
async function importData(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]

  if (!file) return

  const controller = new AbortController()
  localAbortController = controller
  isImporting.value = true
  canCancelLocal.value = true
  localProgress.value = { stage: 'decompressing', indeterminate: true }
  let removeBeforeUnload = () => {}

  try {
    await runWithBackupLock('local-import', async () => {
      // 1. マジックバイト自動判別・解凍・厳格UTF-8デコード・JSONパース（ここまで既存DB無変更）
      const decoded = await decodeBackupBlob(file, {
        signal: controller.signal,
        onProgress: (progress) => {
          localProgress.value = progress
        },
      })

      localProgress.value = { stage: 'validating', indeterminate: true }
      throwIfAborted(controller.signal)

      const data = prepareBackupData(decoded.data)
      decoded.data = null

      // 同期の JSON.parse / prepareBackupData 中にキューへ積まれた UI キャンセル操作を
      // 処理できるようイベントループへ制御を戻してから確認・DB反映へ進む
      await yieldToEventLoop()
      if (controller.signal.aborted) {
        releasePreparedBackupReferences(data)
        throwIfAborted(controller.signal)
      }

      const existingCount = await getItemsCount()
      const importCount = data.items.length
      if (existingCount > 0 && !confirm(
        t('現在{count}件のアイテムがあります。\nインポートすると{importCount}件のアイテムが追加されます。\n続行しますか？', {
          count: existingCount,
          importCount,
        }),
      )) {
        releasePreparedBackupReferences(data)
        return
      }

      // 選択画面が開いている間に別タブで定義が変わった場合は、最新の定義で確認する。
      while (true) {
        throwIfAborted(controller.signal)
        const conflicts = await getBackupCategoryConflicts(data)
        const resolutions = conflicts.length ? await chooseCategoryConflicts(conflicts) : []
        if (!resolutions) {
          releasePreparedBackupReferences(data)
          return
        }

        // 不可逆なDB反映フェーズへ入る直前にイベントループへ制御を戻しキャンセルを確認する
        await yieldToEventLoop()
        if (controller.signal.aborted) {
          releasePreparedBackupReferences(data)
          throwIfAborted(controller.signal)
        }

        const shouldReloadSettings = data.settings.length > 0 || Boolean(data.categories)

        try {
          // DB反映フェーズ開始: 整合性保護のためキャンセル無効化＋離脱警告
          canCancelLocal.value = false
          localProgress.value = { stage: 'applying', indeterminate: true }
          removeBeforeUnload = attachBeforeUnloadGuard()

          await streakStore.runWithAutoCheckInSuspended(async () => {
            await applyBackupData(data, 'merge', resolutions, { signal: controller.signal })
            // DB反映後に検証済みオブジェクト参照を解放してから Pinia ストアを再読込する
            releasePreparedBackupReferences(data)

            // バックアップ復元時は同一端末であっても生体認証を常に無効化する
            await lockStore.syncBiometricDisabledAfterRestore()
            if (shouldReloadSettings) {
              await settingsStore.loadSettings()
              await lockStore.loadSettings()
              await tutorialStore.loadTutorialState()
            }
            dayTitlesStore.$reset()
            await Promise.all([
              categoryStore.fetchCategories(),
              presetsStore.fetchPresets(),
              itemsStore.fetchItems({ force: true }),
              healthDataStore.fetchHealthData({ force: true }),
              routinesStore.fetchAllRoutines(),
              routinesStore.fetchAllRoutineLogs(),
            ])
          })
          break
        }
        catch (error) {
          removeBeforeUnload()
          removeBeforeUnload = () => {}
          canCancelLocal.value = true
          if (!(error instanceof BackupCategoryConflictError)) throw error
          showNotification('error', t(error.i18nKey))
        }
      }

      await refreshItemsCount()
      showNotification('success', t('{count}件のアイテムをインポートしました', { count: importCount }))
    })
  }
  catch (e) {
    showNotification('error', formatBackupError(e, 'インポートに失敗しました'))
  }
  finally {
    removeBeforeUnload()
    localAbortController = null
    isImporting.value = false
    canCancelLocal.value = false
    localProgress.value = null
    // ファイル入力をリセット
    if (input) input.value = ''
  }
}

/**
 * すべてのデータを削除
 */
async function clearAllData() {
  if (isAnyBackupBusy.value) return

  const confirmed = confirm(t('本当にすべてのデータを削除しますか？\nこの操作は取り消せません。\n事前にエクスポートすることをお勧めします。'))

  if (!confirmed) return

  isClearingData.value = true
  try {
    await runWithBackupLock('clear-all-data', async () => {
      await streakStore.runWithAutoCheckInSuspended(async () => {
        // IndexedDBデータベースを完全に削除（他タブでブロックされた場合は完了まで待機）
        await deleteDB()
        await lockStore.disableAndroidBiometric()

        // すべてのPiniaストアをリセット
        itemsStore.$reset()
        routinesStore.$reset()
        dayTitlesStore.$reset()
        presetsStore.$reset()
        categoryStore.$reset()
        healthDataStore.$reset()
        cloudBackupStore.$reset()
        tutorialStore.$reset()
        settingsStore.$reset()
        lockStore.$reset()
        streakStore.$reset()

        // ページをリロードして完全にクリアされた状態にする
        window.location.reload()
      }, { reevaluateAfter: false })
    })
  }
  catch (error) {
    console.error('データの削除に失敗しました:', error)
    showNotification('error', formatBackupError(error, 'データの削除に失敗しました'))
  }
  finally {
    isClearingData.value = false
  }
}

/**
 * サンプルデータを追加
 */
async function addSampleData() {
  // 既存データを確認
  const existingCount = await getItemsCount()
  if (existingCount > 0) {
    existingItemsCount.value = existingCount
    showNotification('error', t('既にデータが存在するため、サンプルデータを追加できません'))
    return
  }

  isLoadingSampleData.value = true

  try {
    const result = await loadSampleData()

    // データを再読み込み
    await itemsStore.fetchItems({ force: true })
    await routinesStore.fetchAllRoutines()
    await presetsStore.fetchPresets()
    await healthDataStore.fetchHealthData({ force: true })
    await refreshItemsCount()

    showNotification(
      'success',
      t('サンプルデータを追加しました\nアイテム: {items}件\n日課: {routines}件\nプリセット: {presets}件\n健康データ: {health}件', {
        items: result.itemsCount,
        routines: result.routinesCount,
        presets: result.presetsCount,
        health: result.healthDataCount,
      }),
    )
  }
  catch (e) {
    const message = e instanceof Error ? e.message : t('サンプルデータの追加に失敗しました')
    showNotification('error', message)
  }
  finally {
    isLoadingSampleData.value = false
  }
}

// 初期化
onMounted(async () => {
  gzipSupported.value = isGzipCompressionSupported()
  if (!gzipSupported.value) {
    exportFormat.value = 'json'
  }
  await refreshItemsCount()
})

function goBack() {
  router.back()
}
</script>

<template>
  <div class="container">
    <BackupCategoryConflictModal
      v-if="categoryConflicts"
      :conflicts="categoryConflicts"
      @confirm="finishCategoryConflicts"
      @close="finishCategoryConflicts(null)"
    />
    <!-- ヘッダー -->
    <header class="menu-header">
      <button
        class="btn btn-secondary btn-icon"
        :aria-label="$t('戻る')"
        @click="goBack"
      >
        <Icon name="mdi:arrow-left" />
      </button>
      <h1>
        <Icon name="mdi:menu" />
        {{ $t('メニュー') }}
      </h1>
    </header>

    <!-- 通知 -->
    <Transition name="notification">
      <div
        v-if="notification"
        class="notification"
        :class="notification.type"
      >
        <Icon :name="notification.type === 'success' ? 'mdi:check-circle' : 'mdi:alert-circle'" />
        {{ notification.message }}
      </div>
    </Transition>

    <!-- チュートリアル -->
    <section class="menu-section card">
      <h2>
        <Icon name="mdi:school" />
        {{ $t('チュートリアル') }}
      </h2>
      <p class="section-description">
        {{ $t('Tasketの使い方や機能を確認できます。いつでも見直すことができます。') }}
      </p>
      <UiButton
        variant="primary"
        block
        @click="openTutorial"
      >
        <Icon name="mdi:play-circle" />
        {{ $t('チュートリアルを見る') }}
      </UiButton>
    </section>

    <!-- PWAインストール（ネイティブアプリ版では非表示） -->
    <section
      v-if="!isNative"
      class="menu-section card"
    >
      <h2>
        <Icon name="mdi:application-import" />
        {{ $t('アプリとしてインストール') }}
      </h2>
      <p class="section-description">
        {{ $t('Tasketをホーム画面に追加して、アプリのように使えます。オフラインでも動作し、起動が高速になります。') }}
      </p>
      <PWAInstallSection />
    </section>

    <!-- TODO一覧 -->
    <section class="menu-section card">
      <h2>
        <Icon name="mdi:checkbox-marked-circle-outline" />
        {{ $t('TODO一覧') }}
      </h2>
      <p class="section-description">
        {{ $t('日時なし・日付のみ・日時指定のすべてのTODOを一覧で管理できます。（日時なしの未完了: {count}件）', { count: unscheduledPendingTodoCount }) }}
      </p>
      <NuxtLink to="/todos">
        <UiButton
          variant="primary"
          block
        >
          <Icon name="mdi:checkbox-marked-circle-outline" />
          {{ $t('TODO一覧を開く') }}
        </UiButton>
      </NuxtLink>
    </section>

    <!-- アプリ設定 -->
    <section class="menu-section card">
      <h2>
        <Icon name="mdi:cog" />
        {{ $t('アプリ設定') }}
      </h2>
      <p class="section-description">
        {{ $t('ダークモード、背景画像などの表示設定を変更できます。') }}
      </p>
      <NuxtLink to="/settings">
        <UiButton
          variant="secondary"
          block
        >
          <Icon name="mdi:cog" />
          {{ $t('設定を開く') }}
        </UiButton>
      </NuxtLink>
    </section>

    <!-- 日課管理 -->
    <section class="menu-section card">
      <h2>
        <Icon name="mdi:checkbox-multiple-marked" />
        {{ $t('日課管理') }}
      </h2>
      <p class="section-description">
        {{ $t('毎日繰り返し行う習慣やタスクを月ごとに設定できます。') }}
      </p>
      <RoutineManager />
    </section>

    <!-- クラウドバックアップ -->
    <section class="menu-section card">
      <h2>
        <Icon name="mdi:cloud-sync" />
        {{ $t('クラウドバックアップ') }}
      </h2>
      <p class="section-description">
        {{ $t('クラウドストレージにデータを自動バックアップできます') }}
      </p>
      <CloudBackupManager />
    </section>

    <!-- データ管理 -->
    <section class="menu-section card">
      <h2>
        <Icon name="mdi:database" />
        {{ $t('データ管理') }}
      </h2>
      <p class="section-description">
        {{ $t('アプリのデータを圧縮JSON（.json.gz）またはJSON（.json）ファイルとしてバックアップ・復元できます。') }}
      </p>

      <BackupProgressBanner
        v-if="localProgress"
        :progress="localProgress"
        :can-cancel="canCancelLocal"
        @cancel="cancelLocalOperation"
      />

      <div class="export-format-selector">
        <label for="backup-export-format">{{ $t('エクスポート形式') }}</label>
        <select
          id="backup-export-format"
          v-model="exportFormat"
          :disabled="isAnyBackupBusy"
        >
          <option
            value="gzip"
            :disabled="!gzipSupported"
          >
            {{ $t('圧縮JSON (.json.gz) - 推奨') }}
          </option>
          <option value="json">
            {{ $t('非圧縮JSON (.json)') }}
          </option>
        </select>
        <p
          v-if="!gzipSupported"
          class="format-fallback-note"
        >
          {{ $t('このブラウザは圧縮形式に非対応のため非圧縮JSONのみ選択できます') }}
        </p>
      </div>

      <div class="menu-buttons">
        <UiButton
          variant="secondary"
          block
          :disabled="isAnyBackupBusy"
          @click="exportData"
        >
          <Icon name="mdi:export" />
          {{ isExporting ? $t('エクスポート中') + '...' : $t('エクスポート') }}
        </UiButton>
        <UiButton
          variant="secondary"
          block
          :disabled="isAnyBackupBusy"
          @click="openImportDialog"
        >
          <Icon name="mdi:import" />
          {{ isImporting ? $t('インポート中') + '...' : $t('インポート') }}
        </UiButton>
        <input
          ref="fileInputRef"
          type="file"
          accept=".json,.gz,.json.gz,application/json,application/gzip,application/x-gzip,application/octet-stream"
          style="display: none"
          @change="importData"
        >
        <UiButton
          variant="primary"
          block
          :disabled="isLoadingSampleData || existingItemsCount > 0 || isAnyBackupBusy"
          @click="addSampleData"
        >
          <Icon name="mdi:lightbulb-on" />
          {{ isLoadingSampleData ? $t('サンプルデータ追加中') + '...' : $t('サンプルデータを追加') }}
        </UiButton>
      </div>
      <div class="sample-data-info">
        <Icon name="mdi:information-outline" />
        <span>
          {{ existingItemsCount > 0 ? $t('既にデータが存在するため、サンプルデータを追加できません') : $t('サンプルデータには、TODO・収入・支出・日課・プリセットの例が含まれます') }}
        </span>
      </div>
      <div class="danger-zone">
        <h3>
          <Icon name="mdi:alert" />
          {{ $t('危険な操作') }}
        </h3>
        <UiButton
          variant="danger"
          block
          :disabled="isAnyBackupBusy"
          @click="clearAllData"
        >
          <Icon name="mdi:delete-forever" />
          {{ $t('すべてのデータを削除') }}
        </UiButton>
      </div>
    </section>

    <!-- アプリ情報 -->
    <section class="menu-section card">
      <h2>
        <Icon name="mdi:information" />
        {{ $t('アプリ情報') }}
      </h2>
      <div class="app-info">
        <div class="app-logo">
          <img
            alt="Tasket"
            src="/icon_with_shadow.png"
            class="logo-icon"
          >
        </div>
        <h3 class="app-name">
          Tasket
        </h3>
        <p class="app-version">
          Version 1.0.0
        </p>
        <p class="app-description">
          {{ $t('TODO・家計簿・カレンダー統合ライフマネジメントPWAアプリケーション') }}
        </p>
      </div>
    </section>

    <!-- 権利表記 -->
    <section class="menu-section card">
      <h2>
        <Icon name="mdi:license" />
        {{ $t('権利表記') }}
      </h2>
      <div class="credits">
        <div class="credit-item">
          <h3>{{ $t('ライセンス') }}</h3>
          <p>MIT License</p>
        </div>
        <div class="credit-item">
          <h3>{{ $t('使用技術') }}</h3>
          <ul class="tech-list">
            <li>Nuxt 4 / Vue 3</li>
            <li>Pinia</li>
            <li>IndexedDB (idb)</li>
            <li>Chart.js</li>
            <li>Material Design Icons</li>
          </ul>
        </div>
        <div class="credit-item">
          <h3>{{ $t('オープンソースライセンス') }}</h3>
          <p class="oss-description">
            {{ $t('このアプリケーションは多くのOSSモジュールを使用しています。') }}
          </p>
          <NuxtLink to="/licenses">
            <UiButton
              variant="secondary"
              block
            >
              <Icon name="mdi:file-document-outline" />
              {{ $t('OSSライセンスを表示') }}
            </UiButton>
          </NuxtLink>
        </div>
      </div>
    </section>
  </div>
</template>

<style lang="scss" scoped>
.menu-header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 24px;

  h1 {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 24px;
    font-weight: 600;
  }
}

.menu-section {
  h2 {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 16px;
    font-weight: 600;
    color: #666;
    margin-bottom: 12px;

    // ダークモード対応
    .dark-mode & {
      color: #b0b0b0;
    }
  }
}

.section-description {
  font-size: 14px;
  color: #666;
  margin-bottom: 16px;
  line-height: 1.5;

  // ダークモード対応
  .dark-mode & {
    color: #b0b0b0;
  }
}

.export-format-selector {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 12px;

  label {
    font-size: 13px;
    font-weight: 500;
    color: #555;

    .dark-mode & {
      color: #b0b0b0;
    }
  }

  select {
    width: 100%;
    padding: 8px 12px;
    border: 1px solid #e0e0e0;
    border-radius: 8px;
    font-size: 14px;
    background-color: #fff;
    color: #333;

    &:focus {
      outline: none;
      border-color: #4a90d9;
    }

    .dark-mode & {
      background-color: #2a2a2a;
      border-color: #444;
      color: #e0e0e0;
    }
  }

  .format-fallback-note {
    margin: 0;
    font-size: 12px;
    color: #888;

    .dark-mode & {
      color: #aaa;
    }
  }
}

.menu-buttons {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.danger-zone {
  margin-top: 24px;
  padding-top: 16px;
  border-top: 1px solid #f0f0f0;

  // ダークモード対応
  .dark-mode & {
    border-color: #444;
  }

  h3 {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 14px;
    font-weight: 500;
    color: #f44336;
    margin-bottom: 12px;
  }
}

.app-info {
  text-align: center;
  padding: 16px 0;

  .logo-icon {
    width: 128px;
    height: 128px;
    object-fit: contain;
  }

  .app-name {
    font-size: 24px;
    font-weight: 700;
    margin-bottom: 4px;
  }

  .app-version {
    font-size: 14px;
    color: #666;
    margin-bottom: 12px;

    // ダークモード対応
    .dark-mode & {
      color: #b0b0b0;
    }
  }

  .app-description {
    font-size: 14px;
    color: #666;
    line-height: 1.5;

    // ダークモード対応
    .dark-mode & {
      color: #b0b0b0;
    }
  }
}

.credits {
  .credit-item {
    padding: 12px 0;
    border-bottom: 1px solid #f0f0f0;

    // ダークモード対応
    .dark-mode & {
      border-color: #444;
    }

    &:last-child {
      border-bottom: none;
    }

    h3 {
      font-size: 14px;
      font-weight: 600;
      color: #666;
      margin-bottom: 4px;

      // ダークモード対応
      .dark-mode & {
        color: #b0b0b0;
      }
    }

    p {
      font-size: 14px;
      color: #333;

      // ダークモード対応
      .dark-mode & {
        color: #e0e0e0;
      }
    }

    .oss-description {
      font-size: 14px;
      color: #666;
      margin-bottom: 12px;

      // ダークモード対応
      .dark-mode & {
        color: #b0b0b0;
      }
    }
  }

  .tech-list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;

    li {
      background-color: #f5f7fa;
      padding: 4px 10px;
      border-radius: 12px;
      font-size: 12px;
      color: #666;

      // ダークモード対応
      .dark-mode & {
        background-color: #333;
        color: #b0b0b0;
      }
    }
  }
}

.notification {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  border-radius: 8px;
  margin-bottom: 16px;
  font-size: 14px;

  &.success {
    background-color: rgba(76, 175, 80, 0.1);
    color: #4caf50;
    border: 1px solid #4caf50;
  }

  &.error {
    background-color: rgba(244, 67, 54, 0.1);
    color: #f44336;
    border: 1px solid #f44336;
  }
}

.sample-data-info {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px;
  background-color: rgba(74, 144, 217, 0.1);
  border-radius: 8px;
  font-size: 13px;
  color: #555;
  margin-top: 12px;
  border: 1px solid rgba(74, 144, 217, 0.3);

  // ダークモード対応
  .dark-mode & {
    background-color: rgba(74, 144, 217, 0.15);
    color: #b0b0b0;
    border-color: rgba(74, 144, 217, 0.4);
  }
}

.notification-enter-active,
.notification-leave-active {
  transition: all 0.3s ease;
}

.notification-enter-from,
.notification-leave-to {
  opacity: 0;
  transform: translateY(-10px);
}

@media (max-width: 600px) {
  .menu-header {
    margin-bottom: 16px;

    h1 {
      font-size: 20px;
    }
  }

  .app-info {
    .logo-icon {
      font-size: 48px;
    }

    .app-name {
      font-size: 20px;
    }
  }
}
</style>
