import { createFileRoute } from '@tanstack/react-router'
import { Dashboard } from '../pages/Home'
import { readHome } from '../addresses/home'

export const Route = createFileRoute('/')({
  component: Dashboard,
  validateSearch: readHome,
})
