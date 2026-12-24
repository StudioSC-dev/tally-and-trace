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

/**
 * A `role="tablist"` of `Tab`s, from React Aria. One Tab stop: Left, Right, Home and End move along it and show the
 * tab they reach at once. The caller draws the chosen panel itself. The tabs sit in one sunken strip, and the chosen
 * one's fill slides along it.
 */
export function Tabs<T extends string>({ value, onChange, className, ...list }: TabsProps<T>) {
  return (
    <AriaTabs className="min-w-0" selectedKey={value} onSelectionChange={(key) => onChange(key as T)}>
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
