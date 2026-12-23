// What stands in the page area until a page's code is there, or when it can't be fetched (STU-985).
import { useEffect } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useAuth } from '../contexts/AuthContext'
import { turnedAway } from '../store/pageCode'
import type { Visitors } from '../store/pageCode'
import { EmptyState } from './EmptyState'
import { PageLoader } from './Loading'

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
  const away = !isLoading && turnedAway(visitors, isAuthenticated)

  useEffect(() => {
    if (!away) return
    void navigate(visitors === 'signedIn' ? { to: '/login', search: { message: undefined } } : { to: '/' })
  }, [away, visitors, navigate])

  return failed && !away ? <Unavailable /> : <PageLoader />
}
