import { createFileRoute } from '@tanstack/react-router'
import { splitPage } from '../components/splitPage'

const page = splitPage(() => import('../pages/TagSummary').then((m) => m.TagSummaryPage), 'signedIn')

export const Route = createFileRoute('/tags/$tagId')({
  component: page.component,
  beforeLoad: page.open,
})
