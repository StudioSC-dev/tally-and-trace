import { createFileRoute } from '@tanstack/react-router'
import { splitPage } from '../components/splitPage'

const page = splitPage(() => import('../pages/ForgotPassword').then((m) => m.ForgotPasswordPage))

export const Route = createFileRoute('/forgot-password')({
  component: page.component,
  beforeLoad: page.open,
})
