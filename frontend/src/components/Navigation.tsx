import { useLayoutEffect, useRef } from 'react'
import type { AnchorHTMLAttributes, Ref } from 'react'
import { Link, createLink, useRouterState } from '@tanstack/react-router'
import { useAuth } from '../contexts/AuthContext'
import { getCurrencyLogoSymbol } from '../utils/currency'
import { lastChoices } from '../store/places'
import { AddButton } from './AddButton'
import { AvatarMenu } from './AvatarMenu'
import { Icon } from './Icon'
import { NAV_TABS } from './navTabs'
import { SelectionPill, SelectionStrip } from './SelectionPill'

/** The wordmark goes to Home but never says it is the current page: the Home tab does. The router sets that last, so it is taken off here. */
const WordmarkLink = createLink(function Wordmark({ ref, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { ref?: Ref<HTMLAnchorElement> }) {
  return <a ref={ref} {...props} aria-current={undefined} />
})

/** The bar from 768px (`md`). Below it `BottomNav` is the bar, and the frame puts the avatar on the page (`Layout`). */
export function Navigation({ avatar }: { avatar: boolean }) {
  const { user } = useAuth()
  const path = useRouterState({ select: (s) => s.location.pathname })
  const strip = useRef<HTMLDivElement>(null)
  // Where the tabs don't fit, the current one is scrolled into the strip: on opening a page, and when a size changes.
  useLayoutEffect(() => {
    const row = strip.current
    const tab = row?.querySelector('[aria-current="page"]')
    if (!row || !tab || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(() => {
      // By the strip's own offset: `scrollIntoView` may move the page too.
      const [room, box] = [row.getBoundingClientRect(), tab.getBoundingClientRect()]
      if (box.left < room.left) row.scrollLeft -= Math.ceil(room.left - box.left)
      else if (box.right > room.right) row.scrollLeft += Math.ceil(box.right - room.right)
    })
    watch.observe(row)
    watch.observe(tab)
    return () => watch.disconnect()
  }, [path])

  return (
    // The bar is the spine band (the `spine` class, index.css): inside it ink, body, muted and line resolve to the
    // on-spine values. safe-area-top pads it by the notch, since index.html asks for a translucent status bar.
    <nav className="safe-area-top spine fixed left-0 right-0 top-0 z-50 hidden md:block">
      <div className="nav-row flex h-16 items-center gap-2 lg:gap-6">
        <WordmarkLink to="/" search={() => lastChoices('/')} state={{ fromTab: true }} className="tap-target flex shrink-0 items-center gap-2.5 text-ink hover:text-body">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-line font-mono text-xs">
            {getCurrencyLogoSymbol(user?.default_currency)}
          </span>
          <span className="hidden text-lg font-semibold lg:inline">Tally &amp; Trace</span>
        </WordmarkLink>
        {/* The strip fits from 768px. It scrolls only if the reader's own text size makes it wider than its room. */}
        <div ref={strip} className="-mx-1 flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-x-auto px-1">
          <SelectionStrip>
            {NAV_TABS.map(({ to, label, icon, onboarding }) => (
              // The router joins className with the active or inactive one, so the base holds only what both share.
              <Link
                key={to}
                to={to}
                // The page as it was last left (STU-971).
                search={() => lastChoices(to)}
                state={{ fromTab: true }}
                data-onboarding={onboarding}
                activeOptions={{ exact: to === '/', includeSearch: false }}
                className="relative isolate flex h-11 shrink-0 items-center gap-2 rounded border border-transparent px-2.5 text-sm lg:px-3.5"
                activeProps={{ className: 'font-semibold text-ink' }}
                inactiveProps={{ className: 'nav-press font-medium text-muted hover:text-ink' }}
              >
                {({ isActive }) => (
                  <>
                    {isActive && <SelectionPill onBar />}
                    <Icon name={icon} />
                    <span className="nav-label" data-label={label}>{label}</span>
                  </>
                )}
              </Link>
            ))}
          </SelectionStrip>
        </div>
        <AddButton />
        {avatar && <AvatarMenu onBar />}
      </div>
    </nav>
  )
}
