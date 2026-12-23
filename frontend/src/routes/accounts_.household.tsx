import { createFileRoute, redirect } from '@tanstack/react-router'
import { withoutYearsOutside } from '../utils/search'
import { HouseholdPage } from '../pages/Household'
import { readHousehold } from '../addresses/household'

export const Route = createFileRoute('/accounts_/household')({
  component: HouseholdPage,
  validateSearch: readHousehold,
  // Months the server refuses (backend `routers/household.py`) fall back to the default when the address is arrived at.
  beforeLoad: ({ search, cause }) => {
    if (cause !== 'enter') return
    const kept = withoutYearsOutside(search, ['from', 'to'], 1900, 2999)
    if (kept) throw redirect({ to: '/accounts/household', search: kept, replace: true })
  },
})
