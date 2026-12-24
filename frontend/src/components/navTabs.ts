import type { IconName } from './Icon'

interface NavTab {
  to: '/' | '/accounts' | '/transactions' | '/allocations' | '/forecast'
  /** The page's own title. */
  label: string
  icon: IconName
  /** What a step of the tour points at. Both bars carry it, and the step picks the one on screen. */
  onboarding?: string
}

/** The pages both bars show, in order. Pages slide by the same order (`TAB_PAGES`, store/places.ts). */
export const NAV_TABS: readonly NavTab[] = [
  { to: '/', label: 'Home', icon: 'home', onboarding: 'nav-home' },
  { to: '/accounts', label: 'Accounts', icon: 'accounts', onboarding: 'nav-accounts' },
  { to: '/transactions', label: 'Activity', icon: 'transactions', onboarding: 'nav-transactions' },
  { to: '/allocations', label: 'Plans', icon: 'allocations', onboarding: 'nav-allocations' },
  { to: '/forecast', label: 'Forecast', icon: 'forecast' },
]
