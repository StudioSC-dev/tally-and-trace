import { createFileRoute } from '@tanstack/react-router'
import { TagSummaryPage } from '../pages/TagSummary'

export const Route = createFileRoute('/tags/$tagId')({
  component: TagSummaryPage,
})
