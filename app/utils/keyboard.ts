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
 * フォーム確定トリガーとして扱うべき Enter キーイベントかどうかを判定する
 */
export function isEnterSubmitEvent(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) return false
  if (event.key !== 'Enter') return false
  if (isImeComposingEvent(event)) return false
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return false
  return true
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
