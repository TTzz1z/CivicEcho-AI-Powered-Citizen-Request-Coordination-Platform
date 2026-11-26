import type { MouseEvent } from 'react'

const INTERACTIVE_ROW_TARGET = [
  'a',
  'button',
  'input',
  'textarea',
  'select',
  'label',
  '.ant-checkbox-wrapper',
  '.ant-table-selection-column',
  '.ant-dropdown-trigger',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="menuitem"]',
  '[data-row-click-ignore]',
].join(', ')

export function shouldIgnoreRowClick(event: MouseEvent<HTMLElement>): boolean {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return true
  }

  const target =
    event.target instanceof Element
      ? event.target
      : (event.target as Node | null)?.parentElement ?? null
  if (target?.closest(INTERACTIVE_ROW_TARGET)) {
    return true
  }

  if (typeof window !== 'undefined' && window.getSelection?.()?.toString().trim()) {
    return true
  }

  return false
}
