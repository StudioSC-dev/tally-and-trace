import type { ReactNode } from 'react'
import { Tab as AriaTab, TabList, Tabs as AriaTabs } from 'react-aria-components/Tabs'
import { stripClass, withSelection } from '../utils/selection'
import { SelectionPill, SelectionStrip } from './SelectionPill'

interface TabsProps<T extends string> {
  /** The chosen tab. */
  value: T
  /** Called with a tab when it is pressed, or reached with the arrow keys, Home or End. */
  onChange: (value: T) => void
  className?: string
  'aria-label'?: string
  'aria-labelledby'?: string
  'data-testid'?: string
  /** One `Tab` per choice. */
  children: ReactNode
}

/** The strip's own padding, which the chosen tab's focus ring is drawn in. */
const ROOM = 4

/**
 * Where a strip is too narrow for its tabs and scrolls (STU-1031), keeps the chosen one in view, when it is chosen and
 * when the sizes change. Only the strip moves. A ref, not an effect, as the tabs come after their strip.
 */
const keepChosenInView = (host: HTMLElement | null) => {
  if (!host) return
  const show = () => {
    const strip = host.querySelector<HTMLElement>('[role="tablist"]')
    const tab = strip?.querySelector('[aria-selected="true"]')
    if (!strip || !tab) return
    const box = tab.getBoundingClientRect()
    const own = strip.getBoundingClientRect()
    if (box.left < own.left + ROOM) strip.scrollLeft += box.left - own.left - ROOM
    else if (box.right > own.right - ROOM) strip.scrollLeft += box.right - own.right + ROOM
  }
  // The fonts, or larger text, change the tabs' sizes without a render.
  const sizes = new ResizeObserver(show)
  const watch = () => {
    for (const tab of host.querySelectorAll('[role="tab"]')) sizes.observe(tab)
    show()
  }
  const changes = new MutationObserver(watch)
  changes.observe(host, { childList: true, subtree: true, attributeFilter: ['aria-selected'] })
  sizes.observe(host)
  watch()
  return () => {
    changes.disconnect()
    sizes.disconnect()
  }
}

/**
 * A `role="tablist"` of `Tab`s, from React Aria. One Tab stop: Left, Right, Home and End move along it and show the
 * tab they reach at once. The caller draws the chosen panel itself. The tabs sit in one sunken strip, and the chosen
 * one's fill slides along it.
 */
export function Tabs<T extends string>({ value, onChange, className, ...list }: TabsProps<T>) {
  return (
    <AriaTabs ref={keepChosenInView} className="min-w-0" selectedKey={value} onSelectionChange={(key) => onChange(key as T)}>
      <SelectionStrip>
        <TabList {...list} className={stripClass(className)} />
      </SelectionStrip>
    </AriaTabs>
  )
}

interface TabProps {
  /** The choice this tab stands for, as `Tabs`' `value` names it. */
  value: string
  /** The element's id, for a panel's `aria-labelledby`. */
  id?: string
  /** The id of the panel it shows. */
  'aria-controls'?: string
  className?: string
  'data-testid'?: string
  children: ReactNode
}

/**
 * One tab: `role="tab"` with `aria-selected` and the selection rule. React Aria writes ids of its own and names a panel
 * of its own, so the caller's `id` and `aria-controls` are put on the element itself.
 */
export function Tab({ value, id, 'aria-controls': controls, className, children, 'data-testid': testId }: TabProps) {
  return (
    <AriaTab
      id={value}
      className={({ isSelected }) => `${withSelection(isSelected, className)} seg-tab`}
      data-testid={testId}
      render={(props) => ('href' in props ? <a {...props} /> : <div {...props} id={id ?? props.id} aria-controls={controls} />)}
    >
      {({ isSelected }) => (
        <>
          {isSelected && <SelectionPill />}
          {children}
        </>
      )}
    </AriaTab>
  )
}
