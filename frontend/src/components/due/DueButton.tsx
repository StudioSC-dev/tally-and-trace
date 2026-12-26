import { Button } from '../Button'
import { Icon } from '../Icon'

/** Where a row's own payment has got to: nothing on its way, sent, or answered (`word` is what it says, once). */
export type DueSaveState = { phase: 'ready' } | { phase: 'saving' } | { phase: 'said'; word: string; pulses: boolean }

interface Props {
  label: string
  testId: string
  /** The row's name, for a button that shows only its icon. */
  name: string
  state: DueSaveState
  disabled: boolean
  /** What it opens is on its way: it says so and keeps the focus. */
  opening?: boolean
  /** A phone's: 44 by 44 px with a check, named by its words. */
  iconOnly: boolean
  /** It only goes somewhere, so a phone's has an arrow: a check would say that it pays. */
  leads?: boolean
  onPress: () => void
}

/**
 * A due row's main button. It is given its action and knows only its three states: ready, "Saving…", and what was
 * recorded, with one pulse. On a page that loads its forms when they are first asked for it also says "Opening…".
 * Whether a form comes between the press and the save is none of its business (STU-993).
 */
export function DueButton({ label, testId, name, state, disabled, opening = false, iconOnly, leads = false, onPress }: Props) {
  return (
    <Button
      variant={iconOnly ? 'quiet' : 'secondary'}
      onClick={onPress}
      // One on its way keeps the focus, so it is not switched off.
      disabled={disabled && state.phase === 'ready' && !opening}
      pending={state.phase !== 'ready' || opening}
      {...(state.phase === 'ready' && opening ? { pendingLabel: 'Opening…' } : {})}
      saved={state.phase === 'said'}
      {...(state.phase === 'said' ? { savedLabel: state.word, pulses: state.pulses } : {})}
      iconOnly={iconOnly}
      {...(iconOnly ? { 'aria-label': `${label}: ${name}` } : {})}
      className={iconOnly ? 'size-11 p-0 text-lg text-ok' : 'min-w-34 px-3 py-1 text-sm'}
      data-testid={testId}
      data-due-main=""
    >
      {iconOnly ? <Icon name={leads ? 'caret-right' : 'success'} /> : label}
    </Button>
  )
}
