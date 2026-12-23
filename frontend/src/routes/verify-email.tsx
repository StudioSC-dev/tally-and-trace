import { createFileRoute } from '@tanstack/react-router'
import { VerifyEmailPage } from '../pages/VerifyEmail'

export const Route = createFileRoute('/verify-email')({
  component: VerifyEmailPage,
  validateSearch: (search: Record<string, unknown>): { token?: string } => {
    return {
      token: (search.token as string) || undefined,
    }
  },
})
