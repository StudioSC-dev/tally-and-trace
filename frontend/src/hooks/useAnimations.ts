import { useSyncExternalStore } from 'react'
import { animationsOn, deviceAsksForLess, setAnimations, subscribeToMotion } from '../utils/motion'

/** The Animations setting, and whether the device asks for less motion, which wins over it. */
export function useAnimations() {
  const on = useSyncExternalStore(subscribeToMotion, animationsOn)
  const lessAsked = useSyncExternalStore(subscribeToMotion, deviceAsksForLess)
  return { on, lessAsked, toggle: () => setAnimations(!on) }
}
