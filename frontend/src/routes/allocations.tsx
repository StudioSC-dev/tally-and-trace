import { createFileRoute } from '@tanstack/react-router'
import { AllocationsPage } from '../pages/Allocations'
import { readAllocations } from '../addresses/allocations'

export const Route = createFileRoute('/allocations')({
  validateSearch: readAllocations,
  component: AllocationsPage,
})
