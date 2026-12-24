import { Outlet } from '@tanstack/react-router'
import { Navigation } from './Navigation'
import { BottomNav } from './BottomNav'
import { useAuth } from '../contexts/AuthContext'
import { OnboardingFlow } from './onboarding/OnboardingFlow'
import { ConfirmProvider } from './ConfirmDialog'
import { ToastProvider } from './Toast'
import { OutboxHost } from './OutboxHost'
import { PageLoader } from './Loading'
import { usePageWait } from '../store/pageCode'
import { useEffect, useState } from 'react'
import { useTagDayRefresh } from '../hooks/useTagDayRefresh'

/**
 * Where pages show (STU-985). The page on screen stays while the next one's code is fetched, for a while: after that a
 * loading state takes its place, and the page is taken down with whatever it had open over the app (a dialog and
 * what it switched off). A page with nothing to show meanwhile (one that is sending the reader on) gets the loading state at once.
 * A change that takes a while says "Opening…" before then (STU-1003), from a region that is always there, outside what moves.
 */
function PageArea({ routeRoot }: { routeRoot?: boolean }) {
  const wait = usePageWait()
  return (
    <>
      <div data-route-root={routeRoot || undefined} className="peer">
        {wait !== 'slow' && <Outlet />}
      </div>
      {wait !== 'none' && (
        <div className={wait === 'slow' ? undefined : 'hidden peer-empty:block'}>
          <PageLoader />
        </div>
      )}
      <p role="status" className="page-sign pointer-events-none fixed inset-x-0 z-40 flex justify-center">
        {wait === 'signed' && <span className="rounded border border-line bg-surface px-3 py-1 text-xs text-muted shadow-overlay">Opening…</span>}
      </p>
    </>
  )
}

export function Layout() {
  const { isAuthenticated, isLoading, user } = useAuth()
  const [showOnboarding, setShowOnboarding] = useState(false)
  useTagDayRefresh()

  useEffect(() => {
    if (!isLoading && isAuthenticated && user && !user.onboarding_completed) {
      setShowOnboarding(true)
    }
  }, [isLoading, isAuthenticated, user])

  if (isLoading) {
    return <PageLoader />
  }

  if (!isAuthenticated) {
    return <PageArea />
  }
  return (
    <>
      {/* No background here on purpose: the page colour lives on <html> so the
          paper texture (a z-index:-1 pseudo-element) is not painted over.
          ConfirmProvider sits outside every page modal's tree (STU-410), and the
          toast outlasts a move between pages. */}
      <ConfirmProvider>
        <ToastProvider>
          {user && <OutboxHost key={user.id} userId={user.id} />}
          <div className="min-h-screen" data-app-shell>
            <Navigation />
            {/* below-nav clears the fixed top nav including its status-bar inset: a flat pt-20
                leaves 16px of slack over the 64px bar, which the ~59px inset on a notched phone
                in standalone mode swallows. pb-20 sm:pb-8 clears the fixed bottom tab bar; --toast-room
                 (Toast.tsx, STU-629) lifts the bottom padding over the toast stack. */}
            <main id="main-content" tabIndex={-1} className="below-nav pb-[max(5rem,var(--toast-room,0px))] sm:pb-[max(2rem,var(--toast-room,0px))]">
              {/* No entrance animation (no .fade-in): a page load moves nothing. Going to another page may (store/pageMoves.ts). */}
              <PageArea routeRoot />
            </main>
            <BottomNav />
            {showOnboarding && (
              <OnboardingFlow
                onComplete={() => {
                  setShowOnboarding(false)
                  // Refresh user data to get updated onboarding_completed status
                  window.location.reload()
                }}
                onSkip={() => {
                  setShowOnboarding(false)
                  // Refresh user data to get updated onboarding_completed status
                  window.location.reload()
                }}
              />
            )}
          </div>
        </ToastProvider>
      </ConfirmProvider>
    </>
  )
}
