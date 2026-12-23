import { createFileRoute } from '@tanstack/react-router'
import { parsePage } from '@tally-trace/shared'
import { AccountDetailPage } from '../pages/AccountDetail'

export const Route = createFileRoute('/accounts_/$accountId')({
  component: AccountDetailPage,
  validateSearch: (search: Record<string, unknown>): { page?: number } => ({ page: parsePage(search.page) }),
})
