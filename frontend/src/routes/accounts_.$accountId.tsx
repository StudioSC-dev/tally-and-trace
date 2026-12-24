import { createFileRoute } from '@tanstack/react-router'
import { parsePage } from '@tally-trace/shared'
import { splitPage } from '../components/splitPage'

const page = splitPage(() => import('../pages/AccountDetail').then((m) => m.AccountDetailPage), 'signedIn')

export const Route = createFileRoute('/accounts_/$accountId')({
  component: page.component,
  beforeLoad: page.open,
  validateSearch: (search: Record<string, unknown>): { page?: number } => ({ page: parsePage(search.page) }),
})
