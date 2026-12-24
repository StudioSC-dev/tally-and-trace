import { createFileRoute } from '@tanstack/react-router'
import { splitPage } from '../components/splitPage'
import { readAllocations } from '../addresses/allocations'

const page = splitPage(() => import('../pages/Allocations').then((m) => m.AllocationsPage), 'signedIn')

export const Route = createFileRoute('/allocations')({
  validateSearch: readAllocations,
  component: page.component,
  beforeLoad: page.open,
})
