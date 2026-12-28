import { createRootRoute } from '@tanstack/react-router'
import { Layout } from '../components/Layout'
import { splitOnShow } from '../components/splitPage'

const NotFound = splitOnShow(() => import('../pages/NotFound').then((m) => m.NotFoundPage))

export const Route = createRootRoute({
  component: Layout,
  notFoundComponent: NotFound,
})
