import { Button } from 'react-aria-components/Button'
import { useEntryForm } from '../hooks/useEntryForm'
import { Icon } from './Icon'

/**
 * Add, in both bars, on every page and from the first paint: it opens the form for a new entry over the page. The one
 * thing that glows (docs/design-system.md, rule 11), so it isn't one of `Button`'s variants. `iconOnly` is the phone's.
 * `data-add-entry` is how the form finds the Add on screen, to give the focus back.
 */
export function AddButton({ iconOnly = false }: { iconOnly?: boolean }) {
  return (
    <Button
      {...useEntryForm()}
      data-add-entry=""
      aria-label={iconOnly ? 'Add entry' : undefined}
      className={`flex shrink-0 items-center justify-center gap-2 rounded bg-add text-sm font-semibold text-on-add shadow-glow hover:brightness-105 active:brightness-95 ${
        iconOnly ? 'tab-add' : 'tap-target h-11 px-3 lg:px-4'
      }`}
    >
      <Icon name="add" />
      {!iconOnly && 'Add'}
    </Button>
  )
}
