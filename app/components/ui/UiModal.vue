<script lang="ts">
// ネストしたモーダル（設定モーダル＋マニュアルモーダル等）でも正しく復元できるよう参照カウントで背景スクロールを抑止
let openModalCount = 0
let previousBodyOverflow = ''
</script>

<script setup lang="ts">
/**
 * 汎用モーダルコンポーネント
 * オーバーレイ付きのモーダルダイアログを提供
 */
const props = defineProps<{
  /** モーダルのタイトル */
  title?: string
  /** 表示状態 */
  show?: boolean
  dark?: boolean
  /** モーダル幅サイズ */
  size?: 'default' | 'large'
  /** 他のモーダルの上に重ねて表示する場合に true */
  nested?: boolean
}>()

const emit = defineEmits<{
  close: []
}>()

let isHoldingScrollLock = false

function acquireScrollLock() {
  if (typeof document === 'undefined' || isHoldingScrollLock) return
  if (openModalCount === 0) {
    previousBodyOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
  }
  openModalCount += 1
  isHoldingScrollLock = true
}

function releaseScrollLock() {
  if (typeof document === 'undefined' || !isHoldingScrollLock) return
  openModalCount = Math.max(0, openModalCount - 1)
  isHoldingScrollLock = false
  if (openModalCount === 0) {
    document.body.style.overflow = previousBodyOverflow
  }
}

watch(() => props.show, (visible) => {
  if (visible) {
    acquireScrollLock()
  }
  else {
    releaseScrollLock()
  }
}, { immediate: true })

onBeforeUnmount(() => {
  releaseScrollLock()
})

/**
 * オーバーレイクリック時の処理（背景クリックで閉じる）
 */
function handleOverlayClick(event: MouseEvent) {
  if (event.target === event.currentTarget) {
    emit('close')
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition name="modal">
      <div
        v-if="show"
        class="ui-modal-overlay"
        :class="{ 'dark-mode': dark, 'ui-modal-overlay--nested': nested }"
        @click="handleOverlayClick"
      >
        <div
          class="ui-modal"
          :class="{ 'ui-modal--large': size === 'large' }"
          role="dialog"
          aria-modal="true"
          :aria-label="title"
        >
          <header
            v-if="title || $slots.header"
            class="ui-modal__header"
          >
            <slot name="header">
              <h2>{{ title }}</h2>
            </slot>
            <UiButton
              variant="secondary"
              icon
              :aria-label="$t('閉じる')"
              @click="emit('close')"
            >
              <Icon name="mdi:close" />
            </UiButton>
          </header>

          <div class="ui-modal__body">
            <slot />
          </div>

          <footer
            v-if="$slots.footer"
            class="ui-modal__footer"
          >
            <slot name="footer" />
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style lang="scss" scoped>
.ui-modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background-color: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  padding: 16px;

  &--nested {
    z-index: 1050;
  }
}

.ui-modal {
  display: flex;
  flex-direction: column;
  background: #fff;
  border-radius: 12px;
  width: 100%;
  max-width: 500px;
  max-height: 90vh;
  max-height: 90dvh;
  overflow: hidden;
  min-width: 0;

  &--large {
    max-width: 720px;
  }

  // ダークモード対応
  .dark-mode & {
    background-color: #2a2a2a;
    color: #e0e0e0;
  }

  &__header {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 16px;
    border-bottom: 1px solid #e0e0e0;

    // ダークモード対応
    .dark-mode & {
      border-color: #444;
    }

    h2 {
      font-size: 18px;
      font-weight: 600;
      margin: 0;
      min-width: 0;
      overflow-wrap: anywhere;
    }
  }

  &__body {
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    padding: 16px;
  }

  &__footer {
    flex-shrink: 0;
    display: flex;
    gap: 8px;
    justify-content: flex-end;
    padding: 16px;
    border-top: 1px solid #e0e0e0;

    // ダークモード対応
    .dark-mode & {
      border-color: #444;
    }
  }
}

// トランジションアニメーション
.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.2s ease;

  .ui-modal {
    transition: transform 0.2s ease;
  }
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;

  .ui-modal {
    transform: scale(0.95);
  }
}

@media (max-width: 600px) {
  .ui-modal-overlay {
    padding: 0;
    align-items: flex-end;
  }

  .ui-modal {
    max-width: 100%;
    margin: 0;
    border-radius: 12px 12px 0 0;
    max-height: 90vh;
    max-height: 90dvh;

    &--large {
      max-width: 100%;
    }

    &__header {
      padding: 12px 16px;
    }

    &__body {
      padding: 12px 16px;
    }

    &__footer {
      padding: 12px 16px;
      flex-wrap: wrap;
    }
  }
}
</style>
