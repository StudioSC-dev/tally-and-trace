import { createFileRoute } from '@tanstack/react-router'
import { splitPage } from '../components/splitPage'
import { readAccounts } from '../addresses/accounts'

const page = splitPage(() => import('../pages/Accounts').then((m) => m.AccountsPage), 'signedIn')

export const Route = createFileRoute('/accounts')({
  component: page.component,
  beforeLoad: page.open,
  validateSearch: readAccounts,
})
