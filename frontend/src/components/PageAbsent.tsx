// What stands in the page area until a page's code is there, or when it can't be fetched (STU-985).
import { useEffect } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useAuth } from '../contexts/AuthContext'
import { EmptyState } from './EmptyState'
import { PageLoader } from './Loading'

/** Who a page is for. Anyone else is sent on without waiting for its code. */
export type Visitors = 'signedIn' | 'signedOut'

function Unavailable() {
  return (
    <div className="page" data-testid="page-unavailable">
      <EmptyState
        role="alert"
        message="This page could not be loaded. Check your connection, then reload."
        action={{ label: 'Reload', onClick: () => window.location.reload() }}
      />
    </div>
  )
}

export function PageAbsent({ failed, visitors }: { failed: boolean; visitors?: Visitors }) {
  const { isAuthenticated, isLoading } = useAuth()
  const navigate = useNavigate()
  const away = !isLoading && (visitors === 'signedIn' ? !isAuthenticated : visitors === 'signedOut' && isAuthenticated)

  useEffect(() => {
    if (!away) return
    void navigate(visitors === 'signedIn' ? { to: '/login', search: { message: undefined } } : { to: '/' })
  }, [away, visitors, navigate])

  return failed && !away ? <Unavailable /> : <PageLoader />
}
