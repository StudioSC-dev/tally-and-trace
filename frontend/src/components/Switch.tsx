import { Switch as AriaSwitch } from 'react-aria-components/Switch'

interface SwitchProps {
  /** Whether it is on. */
  on: boolean
  onToggle: () => void
  'aria-label': string
  'aria-describedby'?: string
  disabled?: boolean
  /** A save is in flight: the switch keeps its state and its focus, and ignores presses. */
  pending?: boolean
  'data-testid'?: string
}

/**
 * An on or off setting: React Aria's `Switch`, a checkbox with `role="switch"` inside a label drawn as a track with a
 * knob. Space turns it; Enter does not. The test id goes on the label, which is what is seen and pressed.
 */
export function Switch({ on, onToggle, disabled = false, pending = false, ...rest }: SwitchProps) {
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
      className={`switch ${on ? 'is-selected ' : ''}relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-line-strong${disabled ? ' opacity-50' : ''}`}
      {...rest}
    >
      <span className={`inline-block h-4 w-4 rounded-full transform transition-transform duration-fast ${on ? 'translate-x-5 bg-accent' : 'translate-x-1 bg-line-strong'}`} />
    </AriaSwitch>
  )
}
