import { createFileRoute } from '@tanstack/react-router'
import { splitPage } from '../components/splitPage'

const page = splitPage(() => import('../pages/ResetPassword').then((m) => m.ResetPasswordPage))

export const Route = createFileRoute('/reset-password')({
  component: page.component,
  beforeLoad: page.open,
  validateSearch: (search: Record<string, unknown>): { token?: string } => {
    return {
      token: search.token ? String(search.token) : undefined,
    }
  },
})
