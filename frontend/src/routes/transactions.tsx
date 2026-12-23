import { createFileRoute, redirect } from '@tanstack/react-router'
import { withoutYearsOutside } from '../utils/search'
import { TransactionsPage } from '../pages/Transactions'
import { readTransactions } from '../addresses/transactions'

export const Route = createFileRoute('/transactions')({
  component: TransactionsPage,
  validateSearch: readTransactions,
  // A day or month the server cannot read (a year outside 0001 to 9999) is dropped when the address is arrived at; a
  // dropped end of a custom range is left open, as a blank one is.
  beforeLoad: ({ search, cause }) => {
    if (cause !== 'enter') return
    const kept = withoutYearsOutside(search, ['month', 'start', 'end', 'first', 'through'], 1, 9999)
    if (!kept) return
    throw redirect({ to: '/transactions', search: kept, replace: true })
  },
})
