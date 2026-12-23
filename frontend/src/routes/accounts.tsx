import { createFileRoute } from '@tanstack/react-router'
import { AccountsPage } from '../pages/Accounts'
import { readAccounts } from '../addresses/accounts'

export const Route = createFileRoute('/accounts')({
  component: AccountsPage,
  validateSearch: readAccounts,
})
