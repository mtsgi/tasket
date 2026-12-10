<script setup lang="ts">
import { Bar, Doughnut } from 'vue-chartjs'
import { ArcElement, BarElement, CategoryScale, Chart as ChartJS, LinearScale, Tooltip } from 'chart.js'
import type { ChartData, ChartOptions } from 'chart.js'
import type { ExpenseCategoryChartType, Item } from '~/types/item'
import { categoryName, groupExpenseCategories } from '~/utils/expenseCategories'
import { formatCurrency } from '~/utils/formatters'
import { formatTime, getEffectiveDateForTime } from '~/utils/dateHelpers'
import ExpenseCategoryBadge from './ExpenseCategoryBadge.vue'

ChartJS.register(ArcElement, BarElement, CategoryScale, LinearScale, Tooltip)

const props = defineProps<{ items: Item[], period: string }>()
const { t, locale } = useI18n()
const categories = useExpenseCategoriesStore()
const settings = useSettingsStore()
const selected = ref<string | null>()
const changing = ref(false)
const error = ref(false)

const groups = computed(() => groupExpenseCategories(props.items, categories.byId).map((group) => {
  const category = group.categoryId ? categories.byId.get(group.categoryId) : undefined
  return {
    ...group,
    category,
    label: category ? categoryName(category, t) : t('未分類'),
    color: category?.color ?? '#777777',
  }
}))

const total = computed(() => groups.value.reduce((sum, group) => sum + group.amount, 0))
const showDoughnut = computed(() => total.value > 0 && groups.value.every(group => group.amount >= 0))
const detail = computed(() => selected.value === undefined
  ? undefined
  : groups.value.find(group => (group.categoryId ?? null) === selected.value))

watch(() => props.period, () => {
  selected.value = undefined
})

const chartData = computed(() => ({
  labels: groups.value.map(group => group.label),
  datasets: [{
    data: groups.value.map(group => group.amount),
    backgroundColor: groups.value.map(group => group.color),
    borderColor: settings.darkMode ? '#2a2a2a' : '#ffffff',
    borderWidth: 1,
  }],
}))

const doughnutData = computed<ChartData<'doughnut'>>(() => chartData.value)
const barData = computed<ChartData<'bar'>>(() => chartData.value)
const doughnutOptions: ChartOptions<'doughnut'> = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: { display: false },
    tooltip: { callbacks: { label: context => formatCurrency(context.parsed) } },
  },
  onClick(_event, active) {
    const group = active[0] && groups.value[active[0].index]
    if (group) selected.value = group.categoryId ?? null
  },
}
const barOptions = computed<ChartOptions<'bar'>>(() => ({
  responsive: true,
  maintainAspectRatio: false,
  indexAxis: 'y',
  plugins: {
    legend: { display: false },
    tooltip: { callbacks: { label: context => formatCurrency(context.parsed.x ?? 0) } },
  },
  scales: {
    x: {
      beginAtZero: true,
      ticks: { color: settings.darkMode ? '#ddd' : '#555', callback: value => formatCurrency(Number(value)) },
    },
    y: { ticks: { color: settings.darkMode ? '#ddd' : '#555' } },
  },
  onClick(_event, active) {
    const group = active[0] && groups.value[active[0].index]
    if (group) selected.value = group.categoryId ?? null
  },
}))

const percent = computed(() => new Intl.NumberFormat(locale.value, { style: 'percent', maximumFractionDigits: 1 }))

async function changeChart(type: ExpenseCategoryChartType) {
  if (changing.value || type === settings.expenseCategoryChartType) return
  changing.value = true
  error.value = false
  try {
    await settings.setExpenseCategoryChartType(type)
  }
  catch {
    error.value = true
  }
  finally {
    changing.value = false
  }
}
</script>

<template>
  <section class="card category-chart">
    <header>
      <h2>
        <Icon name="mdi:chart-donut" />
        {{ t('カテゴリ別支出') }}
      </h2>
      <div class="chart-controls">
        <UiButton
          :variant="settings.expenseCategoryChartType === 'doughnut' ? 'primary' : 'secondary'"
          :aria-pressed="settings.expenseCategoryChartType === 'doughnut'"
          :disabled="changing"
          @click="changeChart('doughnut')"
        >
          {{ t('ドーナツ') }}
        </UiButton>
        <UiButton
          :variant="settings.expenseCategoryChartType === 'bar' ? 'primary' : 'secondary'"
          :aria-pressed="settings.expenseCategoryChartType === 'bar'"
          :disabled="changing"
          @click="changeChart('bar')"
        >
          {{ t('横棒') }}
        </UiButton>
      </div>
    </header>
    <p
      v-if="error"
      role="alert"
    >
      {{ t('グラフ形式の保存に失敗しました') }}
    </p>
    <p v-if="!groups.length">
      {{ t('支出データがありません') }}
    </p>
    <template v-else>
      <div
        v-if="settings.expenseCategoryChartType === 'doughnut' && showDoughnut"
        class="donut"
      >
        <Doughnut
          :data="doughnutData"
          :options="doughnutOptions"
          :aria-label="t('カテゴリ別支出')"
        />
      </div>
      <div
        v-if="settings.expenseCategoryChartType === 'bar'"
        class="bar-scroll"
      >
        <div
          class="bars"
          :style="{ height: `${Math.max(180, groups.length * 36 + 40)}px` }"
        >
          <Bar
            :data="barData"
            :options="barOptions"
            :aria-label="t('カテゴリ別支出')"
          />
        </div>
      </div>
      <ul class="category-breakdown">
        <li
          v-for="group in groups"
          :key="group.categoryId ?? ''"
        >
          <button
            type="button"
            @click="selected = group.categoryId ?? null"
          >
            <ExpenseCategoryBadge
              v-if="group.category"
              :category="group.category"
            />
            <span v-else>{{ group.label }}</span>
            <span class="amount">
              {{ formatCurrency(group.amount) }}
              <small v-if="settings.expenseCategoryChartType === 'doughnut' && showDoughnut">
                {{ percent.format(group.amount / total) }}
              </small>
            </span>
          </button>
        </li>
      </ul>
    </template>
    <UiModal
      v-if="detail"
      show
      :dark="settings.darkMode"
      :title="t('「{category}」の支出明細', { category: detail.label })"
      @close="selected = undefined"
    >
      <p>{{ period }} · {{ formatCurrency(detail.amount) }}</p>
      <ul class="category-breakdown detail">
        <li
          v-for="item in detail.items"
          :key="item.id"
        >
          <div>
            <time>{{ getEffectiveDateForTime(item.scheduled_at, settings.dateChangeLine) }} {{ formatTime(item.scheduled_at) }}</time>
            <span>{{ item.title }}</span>
          </div>
          <span>{{ formatCurrency(item.amount) }}</span>
        </li>
      </ul>
    </UiModal>
  </section>
</template>

<style lang="scss" scoped>
.category-chart {
  header, .chart-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  header {
    justify-content: space-between;
    margin-bottom: 0.75rem;
  }

  h2 {
    font-size: 1rem;
    font-weight: 600;
  }
}

.donut {
  position: relative;
  height: min(60vw, 250px);
  margin-bottom: 0.75rem;
}

.bar-scroll {
  max-height: 28rem;
  overflow-y: auto;
}

.bars {
  position: relative;
}

.category-breakdown {
  list-style: none;
  padding: 0;

  button, &.detail li {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
    min-height: 44px;
    width: 100%;
    color: inherit;
    text-align: start;
  }

  button {
    padding: 0.25rem;
    background: transparent;
    border: 0;
    border-bottom: 1px solid rgba(128, 128, 128, 0.3);
    border-radius: 0;
    font: inherit;
    cursor: pointer;

    &:hover, &:focus-visible {
      background: rgba(128, 128, 128, 0.16);
    }
  }

  .amount {
    margin-inline-start: auto;
    white-space: nowrap;
  }

  small {
    margin-inline-start: 0.35rem;
    font-variant-numeric: tabular-nums;
  }
}

.detail {
  time {
    display: block;
    font-size: 0.85em;
  }

  li {
    padding-block: 0.4rem;
    overflow-wrap: anywhere;
  }

  li + li {
    border-top: 1px solid rgba(128, 128, 128, 0.3);
  }
}
</style>
