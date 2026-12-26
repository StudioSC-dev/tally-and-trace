import { useId } from 'react'
import { Switch } from '../Switch'

interface OptionSwitchProps {
  title: string
  help: string
  helpTestId?: string
  on: boolean
  onToggle: (on: boolean) => void
  disabled?: boolean
  'data-testid'?: string
}

/** One setting under More options (STU-996): its name over what it does, and the switch at the end of the row. */
export function OptionSwitch({ title, help, helpTestId, on, onToggle, ...rest }: OptionSwitchProps) {
  const helpId = useId()
  return (
    <Switch
      aria-label={title}
      aria-describedby={helpId}
      on={on}
      onToggle={() => onToggle(!on)}
      words={
        <>
          <span className="block text-sm font-medium text-ink">{title}</span>
          <span id={helpId} className="block text-xs text-muted" data-testid={helpTestId}>{help}</span>
        </>
      }
      {...rest}
    />
  )
}
