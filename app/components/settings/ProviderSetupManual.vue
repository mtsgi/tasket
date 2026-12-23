<script setup lang="ts">
/**
 * クラウドバックアップ プロバイダー別セットアップマニュアル
 *
 * - v-html を一切使わず構造化データとセマンティックな Vue テンプレートで描画
 * - S3 互換ストレージは Cloudflare R2 / AWS S3 / MinIO・その他を切り替え可能
 * - CORS 設定・IAM ポリシー・長い URL に対するコピー機能と、折りたたみ可能なセキュリティ／トラブルシューティングを提供
 * - 二重スクロールを避けるため内部の縦スクロールを持たず、親 UiModal の単一スクロール領域で自然に閲覧可能
 */
import type { CloudProvider } from '~/types/cloudBackup'
import {
  DEFAULT_ORIGIN_EXAMPLE,
  detectS3SubService,
  getManualUiLabels,
  getServiceManual,
  getSharedBackupSpecGuide,
  resolveManualServiceId,
  resolveOriginPlaceholder,
  S3_SUB_SERVICES,
  type ManualLocale,
  type S3SubServiceId,
} from '~/utils/cloudSetupManuals'

const props = defineProps<{
  provider: CloudProvider
  endpoint?: string
}>()

const { locale } = useI18n()

const selectedS3Service = ref<S3SubServiceId>(detectS3SubService(props.endpoint))
const isSecurityOpen = ref(false)
const isTroubleshootingOpen = ref(false)
const copiedKey = ref<string | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | undefined

watch(
  () => [props.provider, props.endpoint] as const,
  ([newProvider, newEndpoint], [oldProvider]) => {
    if (newProvider === 's3-compatible') {
      if (oldProvider !== 's3-compatible' || newEndpoint) {
        selectedS3Service.value = detectS3SubService(newEndpoint)
      }
    }
    if (newProvider !== oldProvider) {
      isSecurityOpen.value = false
      isTroubleshootingOpen.value = false
    }
  },
)

const currentLocale = computed<ManualLocale>(() => (locale.value === 'en' ? 'en' : 'ja'))

const resolvedOrigin = computed<string>(() => {
  if (typeof window !== 'undefined' && window.location?.origin) {
    const origin = window.location.origin
    if (origin.startsWith('https://') || origin.startsWith('capacitor://')) {
      return origin
    }
  }
  return DEFAULT_ORIGIN_EXAMPLE
})

const isDetectedOrigin = computed<boolean>(() => {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin.startsWith('https://') || window.location.origin.startsWith('capacitor://')
  }
  return false
})

const serviceId = computed(() => resolveManualServiceId(props.provider, selectedS3Service.value))

const manual = computed(() => {
  if (!serviceId.value) return null
  return getServiceManual(serviceId.value, currentLocale.value)
})

const sharedGuide = computed(() => getSharedBackupSpecGuide(currentLocale.value))
const labels = computed(() => getManualUiLabels(currentLocale.value))

function formatCode(raw: string): string {
  return resolveOriginPlaceholder(raw, resolvedOrigin.value)
}

function selectS3Service(id: S3SubServiceId) {
  selectedS3Service.value = id
  isSecurityOpen.value = false
  isTroubleshootingOpen.value = false
}

async function copyText(key: string, text: string) {
  let success = false
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      success = true
    }
  }
  catch {
    success = false
  }

  if (!success && typeof document !== 'undefined') {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    try {
      success = document.execCommand('copy')
    }
    catch {
      success = false
    }
    finally {
      document.body.removeChild(textarea)
    }
  }

  if (success) {
    copiedKey.value = key
    if (copiedTimer !== undefined) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copiedKey.value = null
    }, 2000)
  }
}

onBeforeUnmount(() => {
  if (copiedTimer !== undefined) clearTimeout(copiedTimer)
})
</script>

<template>
  <div class="provider-manual">
    <!-- S3互換サービス切替タブ -->
    <div
      v-if="provider === 's3-compatible'"
      class="service-switcher"
      role="tablist"
      :aria-label="labels.selectS3Service"
    >
      <button
        v-for="service in S3_SUB_SERVICES"
        :key="service.id"
        type="button"
        role="tab"
        class="service-switcher__tab"
        :class="{ 'is-active': selectedS3Service === service.id }"
        :aria-selected="selectedS3Service === service.id"
        :data-service-tab="service.id"
        @click="selectS3Service(service.id)"
      >
        {{ service.label[currentLocale] }}
      </button>
    </div>

    <div
      v-if="!manual"
      class="manual-unsupported"
    >
      <Icon name="mdi:alert-outline" />
      <p>{{ labels.unsupported }}</p>
    </div>

    <template v-else>
      <!-- ヘッダー概要 -->
      <header class="manual-hero">
        <h3 class="manual-hero__title">
          {{ manual.title }}
        </h3>
        <p class="manual-hero__subtitle">
          {{ manual.subtitle }}
        </p>
      </header>

      <!-- バックアップ共通仕様（全サービス共通の仕様を1箇所に集約） -->
      <section
        class="manual-shared-specs"
        :aria-label="sharedGuide.title"
      >
        <div class="manual-shared-specs__header">
          <Icon name="mdi:information-outline" />
          <h4>{{ sharedGuide.title }}</h4>
        </div>
        <dl class="manual-shared-specs__list">
          <div
            v-for="item in sharedGuide.items"
            :key="item.label"
            class="manual-shared-specs__item"
          >
            <dt>{{ item.label }}</dt>
            <dd>{{ item.text }}</dd>
          </div>
        </dl>
      </section>

      <!-- CORS オリジン補助バナー（CORS設定が必要なプロバイダー向け） -->
      <div
        v-if="manual.supportsCorsOriginHelper"
        class="origin-helper"
      >
        <div class="origin-helper__text">
          <span class="origin-helper__label">
            {{ labels.currentOrigin }}
          </span>
          <span class="origin-helper__hint">
            {{ labels.originHint }}
          </span>
        </div>
        <div class="origin-helper__value-row">
          <code class="origin-helper__code">{{ resolvedOrigin }}</code>
          <button
            type="button"
            class="copy-btn"
            :class="{ 'is-copied': copiedKey === 'origin' }"
            :aria-label="copiedKey === 'origin' ? labels.copied : labels.copy"
            @click="copyText('origin', resolvedOrigin)"
          >
            <Icon :name="copiedKey === 'origin' ? 'mdi:check' : 'mdi:content-copy'" />
            <span>{{ copiedKey === 'origin' ? labels.copied : labels.copy }}</span>
          </button>
        </div>
        <p
          v-if="!isDetectedOrigin"
          class="origin-helper__note"
        >
          {{ labels.originFallbackNote }}
        </p>
      </div>

      <!-- 1. 必要な準備 -->
      <section class="manual-section">
        <h4 class="manual-section__heading">
          <span class="manual-section__num">1</span>
          <span>{{ labels.sections.prerequisites }}</span>
        </h4>
        <ul class="manual-bullet-list">
          <li
            v-for="(item, idx) in manual.prerequisites"
            :key="idx"
          >
            {{ item }}
          </li>
        </ul>
      </section>

      <!-- 2. ストレージの作成 -->
      <section class="manual-section">
        <h4 class="manual-section__heading">
          <span class="manual-section__num">2</span>
          <span>{{ labels.sections.storageCreation }}</span>
        </h4>
        <p
          v-if="manual.storageCreation.intro"
          class="manual-section__intro"
        >
          {{ manual.storageCreation.intro }}
        </p>
        <ol class="manual-step-list">
          <li
            v-for="(step, idx) in manual.storageCreation.steps"
            :key="idx"
          >
            {{ step }}
          </li>
        </ol>
        <div
          v-for="(callout, idx) in manual.storageCreation.callouts"
          :key="`storage-callout-${idx}`"
          class="manual-callout"
          :class="`manual-callout--${callout.tone}`"
        >
          <Icon :name="callout.tone === 'warning' ? 'mdi:alert-outline' : 'mdi:information-outline'" />
          <div class="manual-callout__body">
            <strong v-if="callout.title">{{ callout.title }}</strong>
            <p>{{ callout.text }}</p>
          </div>
        </div>
      </section>

      <!-- 3. 認証情報の取得 -->
      <section class="manual-section">
        <h4 class="manual-section__heading">
          <span class="manual-section__num">3</span>
          <span>{{ labels.sections.credentials }}</span>
        </h4>
        <p
          v-if="manual.credentials.intro"
          class="manual-section__intro"
        >
          {{ manual.credentials.intro }}
        </p>
        <ol class="manual-step-list">
          <li
            v-for="(step, idx) in manual.credentials.steps"
            :key="idx"
          >
            {{ step }}
          </li>
        </ol>
        <div
          v-for="block in manual.credentials.codeBlocks"
          :key="block.id"
          class="code-card"
        >
          <div class="code-card__header">
            <span class="code-card__label">{{ block.label }}</span>
            <button
              v-if="block.copyable !== false"
              type="button"
              class="copy-btn"
              :class="{ 'is-copied': copiedKey === block.id }"
              :data-copy-id="block.id"
              @click="copyText(block.id, formatCode(block.code))"
            >
              <Icon :name="copiedKey === block.id ? 'mdi:check' : 'mdi:content-copy'" />
              <span>{{ copiedKey === block.id ? labels.copied : labels.copy }}</span>
            </button>
          </div>
          <pre class="code-card__pre"><code>{{ formatCode(block.code) }}</code></pre>
        </div>
        <div
          v-for="(callout, idx) in manual.credentials.callouts"
          :key="`cred-callout-${idx}`"
          class="manual-callout"
          :class="`manual-callout--${callout.tone}`"
        >
          <Icon :name="callout.tone === 'warning' ? 'mdi:alert-outline' : 'mdi:information-outline'" />
          <div class="manual-callout__body">
            <strong v-if="callout.title">{{ callout.title }}</strong>
            <p>{{ callout.text }}</p>
          </div>
        </div>
      </section>

      <!-- 4. CORS等の必要な追加設定 -->
      <section class="manual-section">
        <h4 class="manual-section__heading">
          <span class="manual-section__num">4</span>
          <span>{{ labels.sections.additionalConfig }}</span>
        </h4>
        <p
          v-if="manual.additionalConfig.intro"
          class="manual-section__intro"
        >
          {{ manual.additionalConfig.intro }}
        </p>
        <ol class="manual-step-list">
          <li
            v-for="(step, idx) in manual.additionalConfig.steps"
            :key="idx"
          >
            {{ step }}
          </li>
        </ol>
        <div
          v-for="block in manual.additionalConfig.codeBlocks"
          :key="block.id"
          class="code-card"
        >
          <div class="code-card__header">
            <span class="code-card__label">{{ block.label }}</span>
            <button
              v-if="block.copyable !== false"
              type="button"
              class="copy-btn"
              :class="{ 'is-copied': copiedKey === block.id }"
              :data-copy-id="block.id"
              @click="copyText(block.id, formatCode(block.code))"
            >
              <Icon :name="copiedKey === block.id ? 'mdi:check' : 'mdi:content-copy'" />
              <span>{{ copiedKey === block.id ? labels.copied : labels.copy }}</span>
            </button>
          </div>
          <pre class="code-card__pre"><code>{{ formatCode(block.code) }}</code></pre>
        </div>
        <div
          v-for="(callout, idx) in manual.additionalConfig.callouts"
          :key="`extra-callout-${idx}`"
          class="manual-callout"
          :class="`manual-callout--${callout.tone}`"
        >
          <Icon :name="callout.tone === 'warning' ? 'mdi:alert-outline' : 'mdi:information-outline'" />
          <div class="manual-callout__body">
            <strong v-if="callout.title">{{ callout.title }}</strong>
            <p>{{ callout.text }}</p>
          </div>
        </div>
      </section>

      <!-- 5. Tasket設定画面への入力値一覧 -->
      <section class="manual-section">
        <h4 class="manual-section__heading">
          <span class="manual-section__num">5</span>
          <span>{{ labels.sections.inputFields }}</span>
        </h4>
        <dl class="field-list">
          <div
            v-for="row in manual.inputFields"
            :key="row.field"
            class="field-card"
          >
            <dt class="field-card__header">
              <span class="field-card__name">{{ row.field }}</span>
              <span
                class="field-card__badge"
                :class="row.required ? 'is-required' : 'is-optional'"
              >
                {{ row.required ? labels.required : labels.optional }}
              </span>
            </dt>
            <dd class="field-card__body">
              <div class="field-card__example-row">
                <code class="field-card__example">{{ row.example }}</code>
                <button
                  v-if="row.copyable"
                  type="button"
                  class="copy-btn copy-btn--compact"
                  :class="{ 'is-copied': copiedKey === `field-${row.field}` }"
                  :aria-label="copiedKey === `field-${row.field}` ? labels.copied : labels.copy"
                  @click="copyText(`field-${row.field}`, row.example)"
                >
                  <Icon :name="copiedKey === `field-${row.field}` ? 'mdi:check' : 'mdi:content-copy'" />
                </button>
              </div>
              <p class="field-card__desc">
                {{ row.description }}
              </p>
            </dd>
          </div>
        </dl>
      </section>

      <!-- 6. 接続テストと初回バックアップ -->
      <section class="manual-section">
        <h4 class="manual-section__heading">
          <span class="manual-section__num">6</span>
          <span>{{ labels.sections.testAndFirstBackup }}</span>
        </h4>
        <ol class="manual-step-list">
          <li
            v-for="(step, idx) in manual.testAndFirstBackup.steps"
            :key="idx"
          >
            {{ step }}
          </li>
        </ol>
      </section>

      <!-- 7. セキュリティ上の注意事項（折りたたみ可能） -->
      <section class="manual-accordion">
        <button
          type="button"
          class="manual-accordion__trigger"
          :aria-expanded="isSecurityOpen"
          aria-controls="manual-security-panel"
          data-accordion-toggle="security"
          @click="isSecurityOpen = !isSecurityOpen"
        >
          <span class="manual-accordion__title">
            <span class="manual-section__num">7</span>
            <Icon name="mdi:shield-lock-outline" />
            <span>{{ labels.sections.securityNotes }}</span>
          </span>
          <Icon
            :name="isSecurityOpen ? 'mdi:chevron-up' : 'mdi:chevron-down'"
            class="manual-accordion__chevron"
          />
        </button>
        <div
          v-show="isSecurityOpen"
          id="manual-security-panel"
          class="manual-accordion__panel"
        >
          <ul class="manual-bullet-list">
            <li
              v-for="(note, idx) in manual.securityNotes"
              :key="idx"
            >
              {{ note }}
            </li>
          </ul>
        </div>
      </section>

      <!-- 8. トラブルシューティング（折りたたみ可能） -->
      <section class="manual-accordion">
        <button
          type="button"
          class="manual-accordion__trigger"
          :aria-expanded="isTroubleshootingOpen"
          aria-controls="manual-troubleshooting-panel"
          data-accordion-toggle="troubleshooting"
          @click="isTroubleshootingOpen = !isTroubleshootingOpen"
        >
          <span class="manual-accordion__title">
            <span class="manual-section__num">8</span>
            <Icon name="mdi:wrench-outline" />
            <span>{{ labels.sections.troubleshooting }}</span>
          </span>
          <Icon
            :name="isTroubleshootingOpen ? 'mdi:chevron-up' : 'mdi:chevron-down'"
            class="manual-accordion__chevron"
          />
        </button>
        <div
          v-show="isTroubleshootingOpen"
          id="manual-troubleshooting-panel"
          class="manual-accordion__panel"
        >
          <dl class="troubleshooting-list">
            <div
              v-for="(item, idx) in manual.troubleshooting"
              :key="idx"
              class="troubleshooting-item"
            >
              <dt class="troubleshooting-item__symptom">
                {{ item.symptom }}
              </dt>
              <dd class="troubleshooting-item__details">
                <p class="troubleshooting-item__cause">
                  <strong>{{ labels.cause }}</strong>
                  {{ item.cause }}
                </p>
                <p class="troubleshooting-item__solution">
                  <strong>{{ labels.solution }}</strong>
                  {{ item.solution }}
                </p>
              </dd>
            </div>
          </dl>
        </div>
      </section>

      <!-- 9. 公式ドキュメントへのリンク -->
      <section class="manual-section manual-section--links">
        <h4 class="manual-section__heading">
          <span class="manual-section__num">9</span>
          <span>{{ labels.sections.officialDocs }}</span>
        </h4>
        <ul class="doc-link-list">
          <li
            v-for="link in manual.officialDocs"
            :key="link.url"
          >
            <a
              :href="link.url"
              target="_blank"
              rel="noopener noreferrer"
              class="doc-link"
            >
              <span class="doc-link__label">{{ link.label }}</span>
              <Icon
                name="mdi:open-in-new"
                class="doc-link__icon"
              />
            </a>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>

<style lang="scss" scoped>
.provider-manual {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
  max-width: 100%;
  color: #333;
  font-size: 14px;
  line-height: 1.65;

  .dark-mode & {
    color: #e0e0e0;
  }
}

.service-switcher {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 4px;
  border-radius: 10px;
  background-color: #f1f4f8;
  border: 1px solid #e0e6ee;

  .dark-mode & {
    background-color: #1f1f1f;
    border-color: #3d3d3d;
  }

  &__tab {
    flex: 1 1 auto;
    min-width: 0;
    padding: 8px 12px;
    border: none;
    border-radius: 7px;
    background: transparent;
    color: #555;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    text-align: center;
    transition: background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;

    &:hover {
      color: #222;
      background-color: rgba(74, 144, 217, 0.08);
    }

    &.is-active {
      background-color: #4a90d9;
      color: #fff;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.14);
    }

    .dark-mode & {
      color: #b8b8b8;

      &:hover {
        color: #f0f0f0;
        background-color: rgba(100, 181, 246, 0.12);
      }

      &.is-active {
        background-color: #4a90d9;
        color: #fff;
      }
    }
  }
}

.manual-unsupported {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 16px;
  border-radius: 8px;
  background-color: #fff8e1;
  border: 1px solid #ffe082;
  color: #6d4c00;

  .dark-mode & {
    background-color: rgba(255, 193, 7, 0.12);
    border-color: rgba(255, 193, 7, 0.35);
    color: #ffd54f;
  }

  p {
    margin: 0;
  }
}

.manual-hero {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-bottom: 12px;
  border-bottom: 1px solid #e5e8ec;

  .dark-mode & {
    border-color: #3f3f3f;
  }

  &__title {
    margin: 0;
    font-size: 18px;
    font-weight: 700;
    color: #1f2937;
    overflow-wrap: anywhere;

    .dark-mode & {
      color: #f3f4f6;
    }
  }

  &__subtitle {
    margin: 0;
    font-size: 13px;
    color: #5a6577;
    overflow-wrap: anywhere;

    .dark-mode & {
      color: #b0b8c4;
    }
  }
}

.manual-shared-specs {
  padding: 12px 14px;
  border-radius: 10px;
  background-color: #f4f8fc;
  border: 1px solid #d5e4f5;

  .dark-mode & {
    background-color: rgba(74, 144, 217, 0.12);
    border-color: rgba(100, 181, 246, 0.3);
  }

  &__header {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;
    color: #2563a8;

    .dark-mode & {
      color: #7cc0ff;
    }

    h4 {
      margin: 0;
      font-size: 14px;
      font-weight: 700;
    }
  }

  &__list {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 10px 14px;
    margin: 0;
  }

  &__item {
    min-width: 0;

    dt {
      font-size: 12px;
      font-weight: 700;
      color: #2b4c70;
      margin-bottom: 2px;

      .dark-mode & {
        color: #a8d4ff;
      }
    }

    dd {
      margin: 0;
      font-size: 12.5px;
      line-height: 1.55;
      color: #3d4856;
      overflow-wrap: anywhere;

      .dark-mode & {
        color: #d6dde6;
      }
    }
  }
}

.origin-helper {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: 10px;
  background-color: #f8f9fb;
  border: 1px solid #e2e6ec;

  .dark-mode & {
    background-color: #22262c;
    border-color: #3d444d;
  }

  &__text {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  &__label {
    font-size: 12px;
    font-weight: 700;
    color: #374151;

    .dark-mode & {
      color: #d1d5db;
    }
  }

  &__hint {
    font-size: 12px;
    color: #647080;

    .dark-mode & {
      color: #9ca3af;
    }
  }

  &__value-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex-wrap: wrap;
  }

  &__code {
    flex: 1 1 180px;
    min-width: 0;
    padding: 6px 10px;
    border-radius: 6px;
    background-color: #eef2f6;
    color: #1f2937;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12.5px;
    overflow-wrap: anywhere;

    .dark-mode & {
      background-color: #16191e;
      color: #93c5fd;
    }
  }

  &__note {
    margin: 0;
    font-size: 12px;
    color: #6b7280;

    .dark-mode & {
      color: #9ca3af;
    }
  }
}

.manual-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;

  &__heading {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-size: 15px;
    font-weight: 700;
    color: #1f2937;
    overflow-wrap: anywhere;

    .dark-mode & {
      color: #f3f4f6;
    }
  }

  &__num {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: 999px;
    background-color: #4a90d9;
    color: #fff;
    font-size: 12px;
    font-weight: 700;
  }

  &__intro {
    margin: 0;
    font-size: 13.5px;
    color: #4b5563;
    overflow-wrap: anywhere;

    .dark-mode & {
      color: #cbd5e1;
    }
  }
}

.manual-bullet-list,
.manual-step-list {
  margin: 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;

  li {
    overflow-wrap: anywhere;
  }
}

.manual-callout {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  font-size: 13px;
  line-height: 1.55;

  svg {
    flex-shrink: 0;
    font-size: 18px;
    margin-top: 2px;
  }

  &__body {
    flex: 1 1 auto;
    min-width: 0;

    strong {
      display: block;
      margin-bottom: 2px;
      font-size: 13px;
    }

    p {
      margin: 0;
      overflow-wrap: anywhere;
    }
  }

  &--info {
    background-color: #eff6ff;
    border: 1px solid #bfdbfe;
    color: #1e40af;

    .dark-mode & {
      background-color: rgba(59, 130, 246, 0.14);
      border-color: rgba(96, 165, 250, 0.35);
      color: #bfdbfe;
    }
  }

  &--warning {
    background-color: #fffbeb;
    border: 1px solid #fde68a;
    color: #92400e;

    .dark-mode & {
      background-color: rgba(245, 158, 11, 0.14);
      border-color: rgba(251, 191, 36, 0.35);
      color: #fde68a;
    }
  }
}

.code-card {
  border-radius: 8px;
  border: 1px solid #d8dee6;
  background-color: #f6f8fa;
  overflow: hidden;
  max-width: 100%;
  min-width: 0;

  .dark-mode & {
    border-color: #3f4650;
    background-color: #191d23;
  }

  &__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 10px;
    background-color: #eaeff5;
    border-bottom: 1px solid #d8dee6;
    flex-wrap: wrap;

    .dark-mode & {
      background-color: #232830;
      border-color: #3f4650;
    }
  }

  &__label {
    font-size: 12px;
    font-weight: 600;
    color: #374151;
    min-width: 0;
    overflow-wrap: anywhere;

    .dark-mode & {
      color: #d1d5db;
    }
  }

  &__pre {
    margin: 0;
    padding: 12px;
    max-width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12px;
    line-height: 1.5;
    white-space: pre;
    color: #1f2937;

    .dark-mode & {
      color: #e5e7eb;
    }

    code {
      font-family: inherit;
    }
  }
}

.copy-btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid #cfd6df;
  background-color: #fff;
  color: #374151;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;

  &:hover {
    border-color: #4a90d9;
    color: #2563a8;
  }

  &.is-copied {
    border-color: #4caf50;
    background-color: rgba(76, 175, 80, 0.12);
    color: #2e7d32;
  }

  &--compact {
    padding: 4px 6px;
  }

  .dark-mode & {
    background-color: #2d333b;
    border-color: #484f58;
    color: #e0e0e0;

    &:hover {
      border-color: #64b5f6;
      color: #93c5fd;
    }

    &.is-copied {
      border-color: #66bb6a;
      background-color: rgba(102, 187, 106, 0.18);
      color: #a5d6a7;
    }
  }
}

.field-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
}

.field-card {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid #e2e6ec;
  background-color: #fff;
  min-width: 0;

  .dark-mode & {
    background-color: #232323;
    border-color: #3d3d3d;
  }

  &__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
    flex-wrap: wrap;
  }

  &__name {
    font-weight: 700;
    font-size: 13.5px;
    color: #1f2937;
    overflow-wrap: anywhere;

    .dark-mode & {
      color: #f3f4f6;
    }
  }

  &__badge {
    font-size: 11px;
    font-weight: 700;
    padding: 1px 7px;
    border-radius: 999px;

    &.is-required {
      background-color: rgba(74, 144, 217, 0.14);
      color: #2563a8;

      .dark-mode & {
        background-color: rgba(100, 181, 246, 0.2);
        color: #93c5fd;
      }
    }

    &.is-optional {
      background-color: #f3f4f6;
      color: #6b7280;

      .dark-mode & {
        background-color: #333;
        color: #9ca3af;
      }
    }
  }

  &__body {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  &__example-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  &__example {
    flex: 1 1 auto;
    min-width: 0;
    display: block;
    padding: 5px 8px;
    border-radius: 6px;
    background-color: #f3f5f8;
    color: #1f2937;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12px;
    overflow-wrap: anywhere;

    .dark-mode & {
      background-color: #181a1f;
      color: #93c5fd;
    }
  }

  &__desc {
    margin: 0;
    font-size: 12.5px;
    color: #556070;
    overflow-wrap: anywhere;

    .dark-mode & {
      color: #b8c0cc;
    }
  }
}

.manual-accordion {
  border-radius: 10px;
  border: 1px solid #e0e5ec;
  background-color: #fafbfc;
  overflow: hidden;

  .dark-mode & {
    border-color: #3f3f3f;
    background-color: #232323;
  }

  &__trigger {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 12px 14px;
    border: none;
    background: transparent;
    color: #1f2937;
    font-size: 14.5px;
    font-weight: 700;
    text-align: left;
    cursor: pointer;

    &:hover {
      background-color: rgba(74, 144, 217, 0.06);
    }

    .dark-mode & {
      color: #f3f4f6;

      &:hover {
        background-color: rgba(100, 181, 246, 0.08);
      }
    }
  }

  &__title {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;

    span:last-child {
      overflow-wrap: anywhere;
    }
  }

  &__chevron {
    flex-shrink: 0;
    font-size: 20px;
    color: #6b7280;

    .dark-mode & {
      color: #9ca3af;
    }
  }

  &__panel {
    padding: 0 14px 14px 14px;
    border-top: 1px solid #e5e8ec;
    padding-top: 12px;

    .dark-mode & {
      border-color: #383838;
    }
  }
}

.troubleshooting-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
}

.troubleshooting-item {
  padding: 10px 12px;
  border-radius: 8px;
  background-color: #fff;
  border: 1px solid #e5e8ec;

  .dark-mode & {
    background-color: #1c1c1c;
    border-color: #383838;
  }

  &__symptom {
    font-weight: 700;
    font-size: 13.5px;
    color: #1f2937;
    margin-bottom: 6px;
    overflow-wrap: anywhere;

    .dark-mode & {
      color: #f3f4f6;
    }
  }

  &__details {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;

    p {
      margin: 0;
      font-size: 13px;
      overflow-wrap: anywhere;
    }
  }
}

.doc-link-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.doc-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid #dbe4f0;
  background-color: #f7faff;
  color: #2563a8;
  text-decoration: none;
  font-size: 13.5px;
  font-weight: 600;
  transition: background-color 0.15s ease, border-color 0.15s ease;

  &:hover {
    background-color: #ebf3fe;
    border-color: #4a90d9;
    text-decoration: underline;
  }

  &__label {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  &__icon {
    flex-shrink: 0;
    font-size: 16px;
  }

  .dark-mode & {
    background-color: rgba(74, 144, 217, 0.12);
    border-color: rgba(100, 181, 246, 0.3);
    color: #93c5fd;

    &:hover {
      background-color: rgba(74, 144, 217, 0.22);
      border-color: #64b5f6;
    }
  }
}

@media (max-width: 420px) {
  .provider-manual {
    gap: 14px;
    font-size: 13.5px;
  }

  .service-switcher {
    &__tab {
      padding: 7px 8px;
      font-size: 12.5px;
    }
  }

  .manual-shared-specs__list {
    grid-template-columns: 1fr;
  }

  .code-card__pre {
    padding: 10px;
    font-size: 11.5px;
  }
}
</style>
