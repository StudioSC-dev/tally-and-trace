// What an address that no page has shows: in the signed-in frame, or in the frame of the sign-in page.
import { useNavigate } from '@tanstack/react-router'
import { useAuth } from '../contexts/AuthContext'
import { Button } from '../components/Button'
import { EmptyState } from '../components/EmptyState'
import { PageHeader } from '../components/PageHeader'

const HEADING = 'Page not found'
const LINE = 'There is nothing at this address.'

export function NotFoundPage() {
  const navigate = useNavigate()
  const { isAuthenticated } = useAuth()
  if (isAuthenticated) {
    return (
      <div className="page" data-testid="page-not-found">
        <PageHeader title={HEADING} />
        <EmptyState message={LINE} action={{ label: 'Go to Home', onClick: () => void navigate({ to: '/' }) }} />
      </div>
    )
  }
  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-12 sm:px-6 lg:px-8" data-testid="page-not-found">
      <div className="w-full max-w-md space-y-3">
        <p className="label">Tally &amp; Trace</p>
        <h1 className="font-serif text-4xl leading-[1.05] text-ink">{HEADING}</h1>
        <p className="text-base text-body">{LINE}</p>
        <Button variant="primary" onClick={() => void navigate({ to: '/login', search: { message: undefined } })}>
          Go to sign in
        </Button>
      </div>
    </div>
  )
}
