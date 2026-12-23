import { createFileRoute } from '@tanstack/react-router'
import { splitPage } from '../components/splitPage'

const page = splitPage(() => import('../pages/Login').then((m) => m.LoginPage), 'signedOut')

export const Route = createFileRoute('/login')({
  component: page.component,
  beforeLoad: page.open,
  validateSearch: (search: Record<string, unknown>): { message?: string } => {
    return {
      message: (search.message as string) || undefined,
    }
  },
})
