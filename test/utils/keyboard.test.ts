import { describe, expect, it, vi } from 'vitest'
import {
  isEnterSubmitEvent,
  isImeComposingEvent,
  isPostCompositionEnterEvent,
  submitFormElement,
} from '~/utils/keyboard'

function createKeyEvent(options: {
  key?: string
  isComposing?: boolean
  keyCode?: number
  shiftKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  defaultPrevented?: boolean
} = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: options.key ?? 'Enter',
    isComposing: options.isComposing ?? false,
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

    it('修飾キー（Shift / Ctrl / Alt / Meta）併用時は false を返す', () => {
      expect(isEnterSubmitEvent(createKeyEvent({ shiftKey: true }))).toBe(false)
      expect(isEnterSubmitEvent(createKeyEvent({ ctrlKey: true }))).toBe(false)
      expect(isEnterSubmitEvent(createKeyEvent({ altKey: true }))).toBe(false)
      expect(isEnterSubmitEvent(createKeyEvent({ metaKey: true }))).toBe(false)
    })

    it('既に defaultPrevented なイベントでは false を返す', () => {
      expect(isEnterSubmitEvent(createKeyEvent({ defaultPrevented: true }))).toBe(false)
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
