import { createFileRoute } from '@tanstack/react-router'
import { splitPage } from '../components/splitPage'

const page = splitPage(() => import('../pages/Settings').then((m) => m.SettingsPage), 'signedIn')

export const Route = createFileRoute('/settings')({
  component: page.component,
  beforeLoad: page.open,
})
