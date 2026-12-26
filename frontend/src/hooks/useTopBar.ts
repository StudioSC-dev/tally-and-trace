import { useSyncExternalStore } from 'react'

/** The width from which the bar is at the top: Tailwind's `md`, as the bars' own classes have it. */
const TOP_BAR = '(min-width: 768px)'

/** Whether that is so now, for what isn't drawn by it. */
export const isWide = (): boolean => window.matchMedia(TOP_BAR).matches
/** Tells when it changes. Returns what stops it. */
export const onWidth = (changed: () => void): (() => void) => {
  const media = window.matchMedia(TOP_BAR)
  media.addEventListener('change', changed)
  return () => media.removeEventListener('change', changed)
}

/** Whether the window is wide enough for the top bar, and for a window in its middle in place of a sheet. Only for what exists once and has to move (the avatar menu): both bars themselves show and hide by CSS. */
export const useTopBar = (): boolean => useSyncExternalStore(onWidth, isWide, () => true)
