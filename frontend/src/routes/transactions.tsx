import { createFileRoute, redirect } from '@tanstack/react-router'
import { withoutYearsOutside } from '../utils/search'
import { splitPage } from '../components/splitPage'
import { readTransactions } from '../addresses/transactions'

const page = splitPage(() => import('../pages/Transactions').then((m) => m.TransactionsPage), 'signedIn')

export const Route = createFileRoute('/transactions')({
  component: page.component,
  validateSearch: readTransactions,
  // A day or month the server cannot read (a year outside 0001 to 9999) is dropped when the address is arrived at; a
  // dropped end of a custom range is left open, as a blank one is.
  beforeLoad: (opening) => {
    const { search, cause } = opening
    if (cause !== 'enter') return page.open(opening)
    const kept = withoutYearsOutside(search, ['month', 'start', 'end', 'first', 'through'], 1, 9999)
    if (!kept) return page.open(opening)
    throw redirect({ to: '/transactions', search: kept, replace: true })
  },
})
