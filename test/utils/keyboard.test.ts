import { describe, expect, it, vi } from 'vitest'
import {
  createImeCompositionGuard,
  isEnterSubmitEvent,
  isImeComposingEvent,
  isPostCompositionEnterEvent,
  shouldPreventEnterImplicitSubmit,
  submitFormElement,
} from '~/utils/keyboard'

function createKeyEvent(options: {
  key?: string
  isComposing?: boolean
  keyCode?: number
  repeat?: boolean
  shiftKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  defaultPrevented?: boolean
} = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: options.key ?? 'Enter',
    isComposing: options.isComposing ?? false,
    repeat: options.repeat ?? false,
    shiftKey: options.shiftKey ?? false,
    ctrlKey: options.ctrlKey ?? false,
    altKey: options.altKey ?? false,
    metaKey: options.metaKey ?? false,
    bubbles: true,
    cancelable: true,
  })
  if (options.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: options.keyCode })
  }
  if (options.defaultPrevented) {
    event.preventDefault()
  }
  return event
}

describe('keyboard ユーティリティ', () => {
  describe('isImeComposingEvent', () => {
    it('isComposing: true を IME 変換中として検出する', () => {
      expect(isImeComposingEvent(createKeyEvent({ isComposing: true }))).toBe(true)
    })

    it('keyCode === 229 を IME 変換関連として検出する', () => {
      expect(isImeComposingEvent(createKeyEvent({ keyCode: 229 }))).toBe(true)
    })

    it('key === "Process" を IME 変換関連として検出する', () => {
      expect(isImeComposingEvent(createKeyEvent({ key: 'Process' }))).toBe(true)
    })

    it('通常の Enter キーでは false を返す', () => {
      expect(isImeComposingEvent(createKeyEvent({ key: 'Enter', keyCode: 13 }))).toBe(false)
    })
  })

  describe('isPostCompositionEnterEvent', () => {
    it('isComposing: false かつ keyCode === 229 かつ Enter のみ true を返す', () => {
      expect(isPostCompositionEnterEvent(createKeyEvent({ isComposing: false, keyCode: 229, key: 'Enter' }))).toBe(true)
      expect(isPostCompositionEnterEvent(createKeyEvent({ isComposing: true, keyCode: 229, key: 'Enter' }))).toBe(false)
      expect(isPostCompositionEnterEvent(createKeyEvent({ isComposing: false, keyCode: 13, key: 'Enter' }))).toBe(false)
    })
  })

  describe('shouldPreventEnterImplicitSubmit', () => {
    it('修飾キー併用 Enter および長押し Enter・Safari 変換直後 Enter で true を返す', () => {
      expect(shouldPreventEnterImplicitSubmit(createKeyEvent({ shiftKey: true }))).toBe(true)
      expect(shouldPreventEnterImplicitSubmit(createKeyEvent({ ctrlKey: true }))).toBe(true)
      expect(shouldPreventEnterImplicitSubmit(createKeyEvent({ altKey: true }))).toBe(true)
      expect(shouldPreventEnterImplicitSubmit(createKeyEvent({ metaKey: true }))).toBe(true)
      expect(shouldPreventEnterImplicitSubmit(createKeyEvent({ repeat: true }))).toBe(true)
      expect(shouldPreventEnterImplicitSubmit(createKeyEvent({ isComposing: false, keyCode: 229 }))).toBe(true)
    })

    it('IME 変換中（isComposing: true）や通常 Enter・Enter 以外では false を返す', () => {
      expect(shouldPreventEnterImplicitSubmit(createKeyEvent({ isComposing: true, keyCode: 229 }))).toBe(false)
      expect(shouldPreventEnterImplicitSubmit(createKeyEvent({ isComposing: true, shiftKey: true }))).toBe(false)
      expect(shouldPreventEnterImplicitSubmit(createKeyEvent({ key: 'Enter', keyCode: 13 }))).toBe(false)
      expect(shouldPreventEnterImplicitSubmit(createKeyEvent({ key: 'a', shiftKey: true }))).toBe(false)
    })
  })

  describe('isEnterSubmitEvent', () => {
    it('通常の Enter キーで true を返す', () => {
      expect(isEnterSubmitEvent(createKeyEvent({ key: 'Enter', keyCode: 13 }))).toBe(true)
    })

    it('Enter 以外のキーでは false を返す', () => {
      expect(isEnterSubmitEvent(createKeyEvent({ key: 'Escape' }))).toBe(false)
    })

    it('IME 変換中・keyCode 229 では false を返す', () => {
      expect(isEnterSubmitEvent(createKeyEvent({ isComposing: true }))).toBe(false)
      expect(isEnterSubmitEvent(createKeyEvent({ keyCode: 229 }))).toBe(false)
    })

    it('修飾キー（Shift / Ctrl / Alt / Meta）併用時や長押し時は false を返す', () => {
      expect(isEnterSubmitEvent(createKeyEvent({ shiftKey: true }))).toBe(false)
      expect(isEnterSubmitEvent(createKeyEvent({ ctrlKey: true }))).toBe(false)
      expect(isEnterSubmitEvent(createKeyEvent({ altKey: true }))).toBe(false)
      expect(isEnterSubmitEvent(createKeyEvent({ metaKey: true }))).toBe(false)
      expect(isEnterSubmitEvent(createKeyEvent({ repeat: true }))).toBe(false)
    })

    it('既に defaultPrevented なイベントでは false を返す', () => {
      expect(isEnterSubmitEvent(createKeyEvent({ defaultPrevented: true }))).toBe(false)
    })
  })

  describe('createImeCompositionGuard', () => {
    it('compositionend 直後の keyCode: 13 Enter を 1 回だけ消費し、2 回目以降は通す', () => {
      const guard = createImeCompositionGuard()
      guard.onCompositionStart()
      expect(guard.isComposing()).toBe(true)

      guard.onCompositionEnd()
      expect(guard.isComposing()).toBe(false)
      expect(guard.consumePostCompositionEnter(createKeyEvent({ key: 'Enter', keyCode: 13 }))).toBe(true)
      expect(guard.consumePostCompositionEnter(createKeyEvent({ key: 'Enter', keyCode: 13 }))).toBe(false)
      guard.reset()
    })

    it('compositionend 後に Enter 以外のキーが来たら確定直後フラグを解除する', () => {
      const guard = createImeCompositionGuard()
      guard.onCompositionStart()
      guard.onCompositionEnd()

      expect(guard.consumePostCompositionEnter(createKeyEvent({ key: 'a' }))).toBe(false)
      expect(guard.consumePostCompositionEnter(createKeyEvent({ key: 'Enter', keyCode: 13 }))).toBe(false)
      guard.reset()
    })

    it('compositionend 後、次のマクロタスク経過で自動的にフラグを解除する', async () => {
      const guard = createImeCompositionGuard()
      guard.onCompositionStart()
      guard.onCompositionEnd()

      await new Promise(resolve => setTimeout(resolve, 0))
      expect(guard.consumePostCompositionEnter(createKeyEvent({ key: 'Enter', keyCode: 13 }))).toBe(false)
      guard.reset()
    })
  })

  describe('submitFormElement', () => {
    it('form.requestSubmit が利用可能な場合は requestSubmit を呼ぶ', () => {
      const form = document.createElement('form')
      const requestSubmit = vi.fn()
      form.requestSubmit = requestSubmit
      const fallback = vi.fn()

      submitFormElement(form, fallback)

      expect(requestSubmit).toHaveBeenCalledTimes(1)
      expect(fallback).not.toHaveBeenCalled()
    })

    it('form が null の場合は fallbackSubmit を呼ぶ', () => {
      const fallback = vi.fn()
      submitFormElement(null, fallback)
      expect(fallback).toHaveBeenCalledTimes(1)
    })
  })
})
