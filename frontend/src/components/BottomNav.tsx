import { Link } from '@tanstack/react-router'
import { AddButton } from './AddButton'
import { Icon } from './Icon'
import { lastChoices } from '../store/places'
import { NAV_TABS } from './navTabs'
import { SelectionPill, SelectionStrip } from './SelectionPill'

/** The bar on a phone, below 768px (`md`). From there `Navigation` is the bar. */
export function BottomNav() {
  return (
    <nav className="safe-area-bottom spine fixed bottom-0 left-0 right-0 z-50 md:hidden">
      <div className="tab-row flex h-16 items-stretch">
        <SelectionStrip>
          {NAV_TABS.map(({ to, label, onboarding, icon }) => (
            <Link
              key={to}
              to={to}
              // The page as it was last left (STU-971).
              search={() => lastChoices(to)}
              state={{ fromTab: true }}
              data-onboarding={onboarding}
              className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1"
              activeOptions={{ exact: to === '/', includeSearch: false }}
              activeProps={{ className: 'font-semibold text-ink' }}
              inactiveProps={{ className: 'font-medium text-muted active:text-ink' }}
            >
              {({ isActive }) => (
                <>
                  {/* The fill sits behind the icon: a tab is about 58px wide at 360px, too narrow for one around the name. */}
                  <span className={`tab-mark relative isolate flex items-center justify-center rounded border border-transparent ${isActive ? '' : 'nav-press'}`}>
                    {isActive && <SelectionPill onBar />}
                    <Icon name={icon} />
                  </span>
                  <span className="nav-label text-[length:min(0.6875rem,11px)]" data-label={label}>{label}</span>
                </>
              )}
            </Link>
          ))}
        </SelectionStrip>
        <AddButton iconOnly />
      </div>
    </nav>
  )
}
