import { Link } from '@tanstack/react-router'
import { Icon } from './Icon'
import { lastChoices } from '../store/places'
import { NAV_TABS } from './navTabs'

const tabBase =
  'relative flex min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 transition-colors duration-150 active:bg-sunken'

export function BottomNav() {
  return (
    // Only visible on mobile – hides at sm (640 px) and above
    <nav className="safe-area-bottom fixed bottom-0 left-0 right-0 z-50 border-t border-line bg-surface sm:hidden">
      <div className="flex h-16 items-stretch">
        {NAV_TABS.map(({ to, label, onboarding, icon }) => (
          <Link
            key={to}
            to={to}
            // The page as it was last left (STU-971).
            search={() => lastChoices(to)}
            state={{ fromTab: true }}
            data-onboarding={onboarding}
            className={tabBase}
            activeOptions={{ exact: to === '/', includeSearch: false }}
            activeProps={{ className: 'text-ink' }}
            inactiveProps={{ className: 'text-muted' }}
          >
            {({ isActive }) => (
              <>
                {/* Active state is a rule above the tab plus ink weight — the
                    blue-on-white fill was the only saturated colour on mobile. */}
                <span
                  aria-hidden
                  className={`absolute inset-x-0 top-0 h-px ${isActive ? 'bg-ink' : 'bg-transparent'}`}
                />
                <Icon name={icon} />
                <span className="label text-[length:min(0.6875rem,11px)]">{label}</span>
              </>
            )}
          </Link>
        ))}
      </div>
    </nav>
  )
}
