/**
 * フォームのキーボード操作・Enter確定判定ユーティリティ
 */

export type EnterKeyHint = 'enter' | 'done' | 'go' | 'next' | 'previous' | 'search' | 'send'

/**
 * IME（日本語入力等）の変換中・変換確定に伴うキーイベントかどうかを判定する
 * Safari/WebKit の compositionend 直後に発火する keyCode === 229 も検出する
 */
export function isImeComposingEvent(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229 || event.key === 'Process'
}

/**
 * Safari/WebKit で compositionend 直後に発火する keyCode === 229 の Enter かどうかを判定する
 * このケースのみ preventDefault() でブラウザの暗黙フォーム送信を抑止する
 * （isComposing === true の間に preventDefault() すると変換確定自体を妨げるブラウザがあるため分離）
 */
export function isPostCompositionEnterEvent(event: KeyboardEvent): boolean {
  return !event.isComposing && event.keyCode === 229 && event.key === 'Enter'
}

/**
 * 送信対象外だが、実ブラウザの暗黙フォーム送信を抑止すべき Enter イベントかどうかを判定する
 * - Safari/WebKit の compositionend 直後 keyCode === 229 の Enter
 * - 修飾キー（Shift / Ctrl / Alt / Meta）併用 Enter
 * - Enter キー長押し（repeat === true）
 * ※ isComposing === true の間は IME の確定処理自体を妨げないよう false を返す
 */
export function shouldPreventEnterImplicitSubmit(event: KeyboardEvent): boolean {
  if (event.key !== 'Enter') return false
  if (event.isComposing) return false
  if (event.keyCode === 229) return true
  return event.repeat || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey
}

/**
 * フォーム確定トリガーとして扱うべき Enter キーイベントかどうかを判定する
 */
export function isEnterSubmitEvent(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) return false
  if (event.key !== 'Enter') return false
  if (event.repeat) return false
  if (isImeComposingEvent(event)) return false
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return false
  return true
}

/**
 * compositionstart / compositionend を追跡し、Capacitor Android WebView や
 * 一部サードパーティ IME で compositionend 直後に isComposing: false, keyCode: 13
 * として届く確定 Enter を 1 回だけ安全にガードするヘルパー
 */
export function createImeCompositionGuard() {
  let composing = false
  let justEndedComposition = false
  let resetTimer: ReturnType<typeof setTimeout> | undefined

  function clearResetTimer() {
    if (resetTimer !== undefined) {
      clearTimeout(resetTimer)
      resetTimer = undefined
    }
  }

  function onCompositionStart() {
    clearResetTimer()
    composing = true
    justEndedComposition = false
  }

  function onCompositionEnd() {
    composing = false
    justEndedComposition = true
    clearResetTimer()
    resetTimer = setTimeout(() => {
      justEndedComposition = false
      resetTimer = undefined
    }, 0)
  }

  /**
   * 現在 IME 変換中かどうかを返す
   */
  function isComposing(): boolean {
    return composing
  }

  /**
   * compositionend 直後に同一ターン／直後キューで届いた確定 Enter であれば消費して true を返す
   * Enter 以外のキーが来た場合は即座に確定直後フラグを解除する
   */
  function consumePostCompositionEnter(event: KeyboardEvent): boolean {
    if (!justEndedComposition) return false
    clearResetTimer()
    justEndedComposition = false
    return event.key === 'Enter'
  }

  function reset() {
    clearResetTimer()
    composing = false
    justEndedComposition = false
  }

  return {
    onCompositionStart,
    onCompositionEnd,
    isComposing,
    consumePostCompositionEnter,
    reset,
  }
}

/**
 * HTML5 バリデーションと @submit ハンドラを経由してフォームを送信する
 */
export function submitFormElement(
  form: HTMLFormElement | null,
  fallbackSubmit: () => void | Promise<void>,
): void {
  if (!form) {
    void fallbackSubmit()
    return
  }
  if (typeof form.requestSubmit === 'function') {
    form.requestSubmit()
    return
  }
  if (typeof form.reportValidity === 'function' && !form.reportValidity()) {
    return
  }
  void fallbackSubmit()
}
