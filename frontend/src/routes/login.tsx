import { createFileRoute } from '@tanstack/react-router'
import { LoginPage } from '../pages/Login'

export const Route = createFileRoute('/login')({
  component: LoginPage,
  validateSearch: (search: Record<string, unknown>): { message?: string } => {
    return {
      message: (search.message as string) || undefined,
    }
  },
})
