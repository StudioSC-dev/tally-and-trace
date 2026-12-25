import { Switch as AriaSwitch } from 'react-aria-components/Switch'

interface Setting {
  /** Whether it is on. */
  on: boolean
  onToggle: () => void
  'aria-describedby'?: string
  disabled?: boolean
  /** A save is in flight: the switch keeps its state and its focus, and ignores presses. */
  pending?: boolean
  'data-testid'?: string
}

/** Its name, or the same as `label`: words beside the track that are pressed with it. */
type SwitchProps = Setting & ({ 'aria-label': string; label?: undefined } | { label: string; 'aria-label'?: undefined })

/**
 * An on or off setting: React Aria's `Switch`, a checkbox with `role="switch"` inside a label, which holds a track with
 * a knob. Space turns it; Enter does not. The label is what is pressed, so it grows to the touch size and the track does
 * not. The test id goes on the label.
 */
export function Switch({ on, onToggle, disabled = false, pending = false, label, ...rest }: SwitchProps) {
  return (
    <AriaSwitch
      isSelected={on}
      onChange={onToggle}
      isDisabled={disabled}
      isReadOnly={pending}
      // Enter in a checkbox sends its form; on a switch it does nothing.
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.preventDefault()
        event.continuePropagation()
      }}
      className={`switch ${on ? 'is-selected ' : ''}relative inline-flex shrink-0 items-center justify-center${label === undefined ? '' : ' gap-3 text-sm font-medium text-ink'}${disabled ? ' opacity-50' : ''}`}
      {...rest}
    >
      <span className="switch-track inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-line-strong">
        <span className={`inline-block h-4 w-4 rounded-full transform transition-transform duration-fast ${on ? 'translate-x-5 bg-accent' : 'translate-x-1 bg-line-strong'}`} />
      </span>
      {label}
    </AriaSwitch>
  )
}
