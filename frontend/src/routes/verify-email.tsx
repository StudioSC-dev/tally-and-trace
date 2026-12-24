import { createFileRoute } from '@tanstack/react-router'
import { splitPage } from '../components/splitPage'

const page = splitPage(() => import('../pages/VerifyEmail').then((m) => m.VerifyEmailPage))

export const Route = createFileRoute('/verify-email')({
  component: page.component,
  beforeLoad: page.open,
  validateSearch: (search: Record<string, unknown>): { token?: string } => {
    return {
      token: (search.token as string) || undefined,
    }
  },
})
