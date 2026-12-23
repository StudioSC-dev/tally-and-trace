import { createFileRoute, redirect } from '@tanstack/react-router'
import { withoutYearsOutside } from '../utils/search'
import { splitPage } from '../components/splitPage'
import { readHousehold } from '../addresses/household'

const page = splitPage(() => import('../pages/Household').then((m) => m.HouseholdPage), 'signedIn')

export const Route = createFileRoute('/accounts_/household')({
  component: page.component,
  validateSearch: readHousehold,
  // Months the server refuses (backend `routers/household.py`) fall back to the default when the address is arrived at.
  beforeLoad: (opening) => {
    const { search, cause } = opening
    if (cause !== 'enter') return page.open(opening)
    const kept = withoutYearsOutside(search, ['from', 'to'], 1900, 2999)
    if (kept) throw redirect({ to: '/accounts/household', search: kept, replace: true })
    return page.open(opening)
  },
})
