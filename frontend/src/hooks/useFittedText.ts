// Text that must stay whole and on one line gets smaller until it fits (STU-994): `data-fit` on a block that doesn't
// wrap. `data-fit="lead"` marks the leading figure; `data-fit="under-lead"` stays smaller than it; `data-fit="amount"`
// is any other figure. A sentence (`data-fit="line"`) never goes under 12px: past that it wraps.
import { useLayoutEffect } from 'react'
import type { RefObject } from 'react'

const SENTENCE_FLOOR = 12

const sizeOf = (node: HTMLElement): number => parseFloat(getComputedStyle(node).fontSize)

function fit(root: HTMLElement): void {
  let lead = Infinity
  for (const node of root.querySelectorAll<HTMLElement>('[data-fit]')) {
    node.style.fontSize = ''
    node.style.whiteSpace = ''
    const floor = node.dataset.fit === 'line' ? SENTENCE_FLOOR : 8
    let size = sizeOf(node)
    if (node.dataset.fit === 'under-lead') size = Math.min(size, lead - 2)
    if (node.scrollWidth > node.clientWidth) size = Math.max(floor, Math.floor((size * node.clientWidth * 2) / node.scrollWidth) / 2)
    if (size !== sizeOf(node)) node.style.fontSize = `${size}px`
    // Widths don't scale exactly with the size: step down until nothing sticks out.
    while (node.clientWidth > 0 && node.scrollWidth > node.clientWidth && size > floor) node.style.fontSize = `${(size -= 0.5)}px`
    if (node.dataset.fit === 'line' && node.scrollWidth > node.clientWidth) node.style.whiteSpace = 'normal'
    if (node.dataset.fit === 'lead') lead = size
  }
}

/** Fits every `data-fit` text under `ref` before it is painted, and again when the width or the fonts change. */
export function useFittedText(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    fit(root)
    let width = root.clientWidth
    const observer = new ResizeObserver(() => {
      if (root.clientWidth === width) return
      width = root.clientWidth
      fit(root)
    })
    observer.observe(root)
    const again = () => fit(root)
    document.fonts.addEventListener('loadingdone', again)
    return () => {
      observer.disconnect()
      document.fonts.removeEventListener('loadingdone', again)
    }
  })
}
