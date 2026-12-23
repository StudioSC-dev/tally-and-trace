import { createFileRoute } from '@tanstack/react-router'
import { splitPage } from '../components/splitPage'

const page = splitPage(() => import('../pages/Register').then((m) => m.RegisterPage), 'signedOut')

export const Route = createFileRoute('/register')({
  component: page.component,
  beforeLoad: page.open,
})
