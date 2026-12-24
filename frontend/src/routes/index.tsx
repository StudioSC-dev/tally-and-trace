import { createFileRoute } from '@tanstack/react-router'
import { splitPage } from '../components/splitPage'
import { readHome } from '../addresses/home'

const page = splitPage(() => import('../pages/Home').then((m) => m.Dashboard), 'signedIn')

export const Route = createFileRoute('/')({
  component: page.component,
  beforeLoad: page.open,
  validateSearch: readHome,
})
