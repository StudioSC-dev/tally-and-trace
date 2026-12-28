// What stands in the page area until a page's code is there, or when it can't be fetched (STU-985).
import { useEffect } from 'react'
import { useNavigate, useRouter } from '@tanstack/react-router'
import type { Visitors } from '../store/pageCode'
import { EmptyState } from './EmptyState'
import { PageLoader } from './Loading'

function Unavailable() {
  return (
    <div className="page" data-testid="page-unavailable">
      <EmptyState
        role="alert"
        className="top-block"
        message="This page could not be loaded. Check your connection, then reload."
        action={{ label: 'Reload', onClick: () => window.location.reload() }}
      />
    </div>
  )
}

/** `away`: this reader is not one the page is for. */
export function PageAbsent({ failed, away, visitors }: { failed: boolean; away: boolean; visitors?: Visitors }) {
  const navigate = useNavigate()
  const router = useRouter()

  useEffect(() => {
    // Already on the way to sign in: asking again would drop the message that move carries.
    if (!away || (visitors === 'signedIn' && router.latestLocation.pathname === '/login')) return
    void navigate(visitors === 'signedIn' ? { to: '/login', search: { message: undefined } } : { to: '/' })
  }, [away, visitors, navigate, router])

  return failed && !away ? <Unavailable /> : <PageLoader />
}
