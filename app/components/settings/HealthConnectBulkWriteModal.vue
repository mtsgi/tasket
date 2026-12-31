<script setup lang="ts">
/**
 * Health Connect一括書き込みモーダル
 * 対象期間の選択 → 事前プレビュー（見込み）確認 → 1日ずつ書き込み（進捗表示・中止可）→ 結果サマリー
 * を1つのモーダルで提供する。
 */
import dayjs from 'dayjs'
import { useSettingsStore } from '~/stores/settings'
import { HealthConnectBusyError, useHealthDataStore } from '~/stores/healthData'
import { getAllHealthData, getHealthDataByDateRange } from '~/utils/db'
import {
  HEALTH_CONNECT_METRICS,
  getHealthConnectPermissions,
  planHealthConnectBulkWrite,
  resolveHealthConnectBulkWriteRange,
  type HealthConnectBulkWriteProgress,
  type HealthConnectBulkWritePlan,
  type HealthConnectBulkWriteRangeError,
  type HealthConnectBulkWriteRangeMode,
  type HealthConnectBulkWriteResult,
  type HealthConnectMetricKey,
  type HealthConnectPermissionsMap,
} from '~/utils/healthConnect'

const props = defineProps<{
  show: boolean
  permissions: HealthConnectPermissionsMap
}>()

const emit = defineEmits<{
  close: []
}>()

const { t } = useI18n()
const settingsStore = useSettingsStore()
const healthDataStore = useHealthDataStore()

type Phase = 'config' | 'running' | 'result'

const phase = ref<Phase>('config')
const mode = ref<HealthConnectBulkWriteRangeMode>('last30')
const customStart = ref('')
const customEnd = ref('')
const earliestDate = ref<string | undefined>(undefined)
const today = ref(dayjs().format('YYYY-MM-DD'))

const plan = ref<HealthConnectBulkWritePlan | null>(null)
const rangeError = ref<HealthConnectBulkWriteRangeError | null>(null)
const resolvedRange = ref<{ startDate: string, endDate: string } | null>(null)
const isPlanning = ref(false)
const progress = ref<HealthConnectBulkWriteProgress>({ processedDays: 0, totalDays: 0 })
const cancelRequested = ref(false)
const result = ref<HealthConnectBulkWriteResult | null>(null)
const errorMessage = ref('')

let planToken = 0
let isUnmounted = false

// モーダル表示時に最新の権限状態を再取得して保持する（権限変更後でもプレビューを正確にする）
const currentPermissions = ref<HealthConnectPermissionsMap>(props.permissions)

const modeOptions = computed<Array<{ value: HealthConnectBulkWriteRangeMode, label: string }>>(() => [
  { value: 'last30', label: t('直近30日') },
  { value: 'last90', label: t('直近90日') },
  { value: 'custom', label: t('期間指定') },
  { value: 'all', label: t('全期間') },
])

const rangeErrorMessage = computed(() => {
  switch (rangeError.value) {
    case 'missingDates':
      return t('開始日と終了日を入力してください')
    case 'invalidDate':
      return t('日付の形式が正しくありません')
    case 'invalidOrder':
      return t('開始日は終了日以前の日付を指定してください')
    case 'futureDate':
      return t('未来の日付は指定できません')
    case 'noData':
      return t('書き込み対象のローカル健康データがありません')
    default:
      return ''
  }
})

const metricLabels = computed<Record<HealthConnectMetricKey, string>>(() => ({
  steps: t('歩数'),
  sleep: t('睡眠時間'),
  heartRate: t('心拍数'),
  weight: t('体重'),
  bodyFatPercentage: t('体脂肪率'),
  waterIntake: t('水分摂取量'),
  exerciseMinutes: t('運動時間'),
}))

const perMetricRows = computed(() => {
  if (!plan.value) {
    return []
  }
  return HEALTH_CONNECT_METRICS
    .filter(key => (plan.value!.perMetric[key] ?? 0) > 0)
    .map(key => ({ key, label: metricLabels.value[key], count: plan.value!.perMetric[key] ?? 0 }))
})

const canStart = computed(() =>
  phase.value === 'config'
  && !isPlanning.value
  && plan.value !== null
  && plan.value.targetDays > 0
  && healthDataStore.hcOperation === null,
)

const progressPercent = computed(() => {
  const { processedDays, totalDays } = progress.value
  if (totalDays <= 0) {
    return 0
  }
  return Math.min(100, Math.round((processedDays / totalDays) * 100))
})

const resultTitle = computed(() => {
  if (result.value?.aborted) {
    return t('一括書き込みを中断しました（連続してエラーが発生しました）')
  }
  if (result.value?.cancelled) {
    return t('一括書き込みを中止しました')
  }
  return t('一括書き込みが完了しました')
})

/**
 * 選択中の期間でローカルデータを取得し、事前プレビュー（見込み）を再計算する
 */
async function refreshPlan() {
  const token = ++planToken
  plan.value = null
  resolvedRange.value = null
  rangeError.value = null
  today.value = dayjs().format('YYYY-MM-DD')

  const range = resolveHealthConnectBulkWriteRange(mode.value, {
    today: today.value,
    earliestDate: earliestDate.value,
    customStart: customStart.value,
    customEnd: customEnd.value,
  })
  if (!range.ok) {
    rangeError.value = range.reason
    return
  }

  isPlanning.value = true
  try {
    const list = await getHealthDataByDateRange(range.startDate, range.endDate)
    if (token !== planToken) {
      return
    }
    resolvedRange.value = { startDate: range.startDate, endDate: range.endDate }
    plan.value = planHealthConnectBulkWrite(list, currentPermissions.value)
  }
  catch (e) {
    console.error('Failed to build Health Connect bulk write plan:', e)
    if (token === planToken) {
      errorMessage.value = t('一括書き込みの事前確認に失敗しました')
    }
  }
  finally {
    if (token === planToken) {
      isPlanning.value = false
    }
  }
}

async function loadEarliestDate() {
  try {
    const all = await getAllHealthData()
    // YYYY-MM-DD 形式の日付のみを対象に最古日を求める
    earliestDate.value = all
      .map(d => d.date)
      .filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date))
      .sort()[0]
  }
  catch (e) {
    console.error('Failed to load earliest health data date:', e)
    earliestDate.value = undefined
  }
}

function resetState() {
  phase.value = 'config'
  mode.value = 'last30'
  customStart.value = ''
  customEnd.value = ''
  plan.value = null
  result.value = null
  errorMessage.value = ''
  cancelRequested.value = false
  progress.value = { processedDays: 0, totalDays: 0 }
}

async function refreshPermissions() {
  currentPermissions.value = props.permissions
  try {
    const latest = await getHealthConnectPermissions()
    currentPermissions.value = latest.permissions
  }
  catch (e) {
    // 取得に失敗した場合は親から渡された権限状態を使用する
    console.error('Failed to refresh Health Connect permissions:', e)
  }
}

watch(() => props.show, async (visible) => {
  if (visible) {
    resetState()
    await Promise.all([loadEarliestDate(), refreshPermissions()])
    if (isUnmounted || !props.show) {
      return
    }
    await refreshPlan()
  }
  else {
    planToken++
    // 実行中に表示が閉じられた場合は、現在の1日分の完了後に処理を停止する
    cancelRequested.value = true
  }
}, { immediate: true })

onBeforeUnmount(() => {
  // 画面離脱（Androidの戻る操作等）で書き込みが裏で走り続けないよう中止を要求する
  isUnmounted = true
  planToken++
  cancelRequested.value = true
})

watch([mode, customStart, customEnd], () => {
  if (props.show && phase.value === 'config') {
    errorMessage.value = ''
    refreshPlan()
  }
})

async function startWrite() {
  if (!canStart.value || !resolvedRange.value) {
    return
  }
  const { startDate, endDate } = resolvedRange.value
  errorMessage.value = ''
  cancelRequested.value = false
  progress.value = { processedDays: 0, totalDays: plan.value?.totalLocalDays ?? 0 }
  phase.value = 'running'
  try {
    const writeResult = await healthDataStore.writeRangeToHealthConnect({
      startDate,
      endDate,
      onProgress: (p) => {
        if (!isUnmounted) {
          progress.value = p
        }
      },
      shouldCancel: () => cancelRequested.value || isUnmounted,
    })

    // 1日以上書き込みに成功した場合は最終同期日時を更新する（画面離脱後でも更新する）
    if (writeResult.writtenDays > 0) {
      try {
        await settingsStore.updateHealthConnectSettings({
          lastSyncedAt: new Date().toISOString(),
        })
      }
      catch (e) {
        console.error('Failed to update Health Connect lastSyncedAt:', e)
      }
    }

    if (isUnmounted || !props.show) {
      return
    }
    result.value = writeResult
    phase.value = 'result'
  }
  catch (e) {
    console.error('Failed to bulk write to Health Connect:', e)
    if (isUnmounted || !props.show) {
      return
    }
    errorMessage.value = e instanceof HealthConnectBusyError
      ? t('Health Connectの別の処理が実行中です。完了後にもう一度お試しください')
      : t('Health Connectへの一括書き込みに失敗しました')
    phase.value = 'config'
    await refreshPlan()
  }
}

function requestCancel() {
  cancelRequested.value = true
}

/**
 * 実行中は閉じられないようにする（中止ボタンから停止する）
 */
function handleClose() {
  if (phase.value === 'running') {
    return
  }
  emit('close')
}

const darkMode = computed(() => settingsStore.darkMode)
</script>

<template>
  <UiModal
    :show="show"
    :dark="darkMode"
    :title="$t('Health Connectへ一括書き込み')"
    @close="handleClose"
  >
    <!-- 設定・プレビュー -->
    <div
      v-if="phase === 'config'"
      class="hc-bulk"
    >
      <fieldset class="hc-bulk__field">
        <legend>{{ $t('対象期間') }}</legend>
        <label
          v-for="option in modeOptions"
          :key="option.value"
          class="hc-bulk__radio"
        >
          <input
            v-model="mode"
            type="radio"
            name="hc-bulk-range-mode"
            :value="option.value"
          >
          <span>{{ option.label }}</span>
        </label>
      </fieldset>

      <div
        v-if="mode === 'custom'"
        class="hc-bulk__dates"
      >
        <label>
          <span>{{ $t('開始日') }}</span>
          <input
            v-model="customStart"
            type="date"
            :max="today"
          >
        </label>
        <label>
          <span>{{ $t('終了日') }}</span>
          <input
            v-model="customEnd"
            type="date"
            :max="today"
          >
        </label>
      </div>

      <p
        v-if="rangeErrorMessage"
        class="hc-bulk__error"
        role="alert"
      >
        {{ rangeErrorMessage }}
      </p>
      <p
        v-if="errorMessage"
        class="hc-bulk__error"
        role="alert"
      >
        {{ errorMessage }}
      </p>

      <p
        v-if="isPlanning"
        class="hc-bulk__hint"
      >
        {{ $t('事前確認を計算中...') }}
      </p>

      <section
        v-else-if="plan && resolvedRange"
        class="hc-bulk__preview"
      >
        <h3>{{ $t('事前確認（見込み）') }}</h3>
        <dl>
          <div>
            <dt>{{ $t('対象期間') }}</dt>
            <dd>{{ resolvedRange.startDate }} 〜 {{ resolvedRange.endDate }}</dd>
          </div>
          <div>
            <dt>{{ $t('ローカルデータのある日数') }}</dt>
            <dd>{{ $t('{count}日', { count: plan.totalLocalDays }) }}</dd>
          </div>
          <div class="hc-bulk__strong">
            <dt>{{ $t('書き込み対象') }}</dt>
            <dd>{{ $t('{days}日 / {fields}項目', { days: plan.targetDays, fields: plan.targetFieldsCount }) }}</dd>
          </div>
          <div
            v-for="row in perMetricRows"
            :key="row.key"
            class="hc-bulk__sub"
          >
            <dt>{{ row.label }}</dt>
            <dd>{{ $t('{count}項目', { count: row.count }) }}</dd>
          </div>
          <div>
            <dt>{{ $t('変更なし（スキップ）') }}</dt>
            <dd>{{ $t('{count}日', { count: plan.unchangedDays }) }}</dd>
          </div>
          <div>
            <dt>{{ $t('ローカル優先（見込み）') }}</dt>
            <dd>{{ $t('{count}項目', { count: plan.localOnlyFieldsCount }) }}</dd>
          </div>
          <div>
            <dt>{{ $t('権限不足（見込み）') }}</dt>
            <dd>{{ $t('{count}項目', { count: plan.permissionLimitedFieldsCount }) }}</dd>
          </div>
        </dl>

        <p
          v-if="plan.targetDays === 0"
          class="hc-bulk__hint"
        >
          {{ $t('書き込み対象はありません（変更なし）') }}
        </p>
        <p class="hc-bulk__note">
          {{ $t('Health Connect上の集計値がTasketの値に揃うよう差分が書き込まれます。過去の日付も対象です。') }}
        </p>
        <p class="hc-bulk__note">
          {{ $t('加算型項目（歩数・水分摂取量・運動時間）は書き込み時にHealth Connect上の他アプリの記録を再確認するため、実際の結果はプレビューと異なる場合があります') }}
        </p>
      </section>
    </div>

    <!-- 実行中 -->
    <div
      v-else-if="phase === 'running'"
      class="hc-bulk hc-bulk__running"
    >
      <p class="hc-bulk__progress-text">
        {{ $t('{processed} / {total} 日処理中', { processed: progress.processedDays, total: progress.totalDays }) }}
      </p>
      <div
        class="hc-bulk__bar"
        role="progressbar"
        :aria-valuenow="progressPercent"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div
          class="hc-bulk__bar-fill"
          :style="{ width: `${progressPercent}%` }"
        />
      </div>
      <p
        v-if="progress.currentDate"
        class="hc-bulk__hint"
      >
        {{ progress.currentDate }}
      </p>
      <p
        v-if="cancelRequested"
        class="hc-bulk__hint"
      >
        {{ $t('中止しています...（処理中の1日分の完了後に停止します）') }}
      </p>
    </div>

    <!-- 結果サマリー -->
    <div
      v-else-if="phase === 'result' && result"
      class="hc-bulk"
    >
      <h3>{{ resultTitle }}</h3>
      <section class="hc-bulk__preview">
        <dl>
          <div class="hc-bulk__strong">
            <dt>{{ $t('書き込み成功') }}</dt>
            <dd>{{ $t('{days}日 / {fields}項目', { days: result.writtenDays, fields: result.writtenFieldsCount }) }}</dd>
          </div>
          <div>
            <dt>{{ $t('変更なし（スキップ）') }}</dt>
            <dd>{{ $t('{count}日', { count: result.unchangedDays }) }}</dd>
          </div>
          <div>
            <dt>{{ $t('ローカル優先') }}</dt>
            <dd>{{ $t('{count}項目', { count: result.localOnlyFieldsCount }) }}</dd>
          </div>
          <div>
            <dt>{{ $t('権限不足') }}</dt>
            <dd>{{ $t('{count}項目', { count: result.permissionSkippedFieldsCount }) }}</dd>
          </div>
          <div v-if="result.invalidFieldsCount > 0">
            <dt>{{ $t('無効な値') }}</dt>
            <dd>{{ $t('{count}項目', { count: result.invalidFieldsCount }) }}</dd>
          </div>
          <div>
            <dt>{{ $t('失敗') }}</dt>
            <dd>{{ $t('{days}日 / {fields}項目', { days: result.failedDays, fields: result.failedFieldsCount }) }}</dd>
          </div>
          <div v-if="result.remainingDays > 0">
            <dt>{{ $t('未処理（再実行で続きから処理されます）') }}</dt>
            <dd>{{ $t('{count}日', { count: result.remainingDays }) }}</dd>
          </div>
        </dl>
      </section>
    </div>

    <template #footer>
      <div class="hc-bulk__footer">
        <template v-if="phase === 'config'">
          <UiButton
            variant="secondary"
            @click="handleClose"
          >
            {{ $t('キャンセル') }}
          </UiButton>
          <UiButton
            variant="primary"
            :disabled="!canStart"
            @click="startWrite"
          >
            <Icon name="mdi:cloud-upload-outline" />
            {{ $t('書き込みを開始') }}
          </UiButton>
        </template>
        <template v-else-if="phase === 'running'">
          <UiButton
            variant="secondary"
            :disabled="cancelRequested"
            @click="requestCancel"
          >
            {{ $t('中止') }}
          </UiButton>
        </template>
        <template v-else>
          <UiButton
            variant="primary"
            @click="handleClose"
          >
            {{ $t('閉じる') }}
          </UiButton>
        </template>
      </div>
    </template>
  </UiModal>
</template>

<style lang="scss" scoped>
.hc-bulk {
  display: flex;
  flex-direction: column;
  gap: 12px;

  h3 {
    margin: 0;
    font-size: 15px;
  }

  &__field {
    border: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;

    legend {
      font-size: 13px;
      font-weight: 600;
      margin-bottom: 8px;
      padding: 0;
    }
  }

  &__radio {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    border: 1px solid #ddd;
    border-radius: 8px;
    font-size: 14px;
    cursor: pointer;

    .dark-mode & {
      border-color: #444;
    }
  }

  &__dates {
    display: flex;
    gap: 12px;

    label {
      display: flex;
      flex-direction: column;
      gap: 4px;
      flex: 1;
      font-size: 13px;
      min-width: 0;
    }

    input {
      padding: 8px;
      border: 1px solid #ccc;
      border-radius: 6px;
      font-size: 14px;
      background: inherit;
      color: inherit;
      min-width: 0;

      .dark-mode & {
        border-color: #555;
      }
    }
  }

  &__error {
    margin: 0;
    font-size: 13px;
    color: #d32f2f;

    .dark-mode & {
      color: #ef9a9a;
    }
  }

  &__hint,
  &__note {
    margin: 0;
    font-size: 12px;
    color: #666;

    .dark-mode & {
      color: #b0b0b0;
    }
  }

  &__preview {
    padding: 12px;
    background-color: #f8f9fa;
    border: 1px solid #e0e0e0;
    border-radius: 8px;

    .dark-mode & {
      background-color: #222;
      border-color: #444;
    }

    dl {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin: 8px 0;
    }

    dl > div {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      font-size: 13px;
    }

    dt,
    dd {
      margin: 0;
    }
  }

  &__strong {
    font-weight: 700;
  }

  &__sub {
    padding-left: 12px;
    font-size: 12px;
    color: #666;

    .dark-mode & {
      color: #b0b0b0;
    }
  }

  &__progress-text {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    text-align: center;
  }

  &__bar {
    height: 10px;
    border-radius: 5px;
    background-color: #e0e0e0;
    overflow: hidden;

    .dark-mode & {
      background-color: #444;
    }
  }

  &__bar-fill {
    height: 100%;
    background-color: #4a90d9;
    transition: width 0.2s ease;
  }

  &__footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    flex-wrap: wrap;
  }
}

@media (max-width: 600px) {
  .hc-bulk__dates {
    flex-direction: column;
  }
}
</style>
