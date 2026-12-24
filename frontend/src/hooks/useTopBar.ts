import { useSyncExternalStore } from 'react'

/** The width from which the bar is at the top: Tailwind's `md`, as the bars' own classes have it. */
const TOP_BAR = '(min-width: 768px)'

const subscribe = (changed: () => void): (() => void) => {
  const media = window.matchMedia(TOP_BAR)
  media.addEventListener('change', changed)
  return () => media.removeEventListener('change', changed)
}

/** Whether the window is wide enough for the top bar. Only for what exists once and has to move (the avatar menu): both bars themselves show and hide by CSS. */
export const useTopBar = (): boolean => useSyncExternalStore(subscribe, () => window.matchMedia(TOP_BAR).matches)
