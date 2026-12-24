import type { HTMLAttributes, ReactNode } from 'react'
import { ToggleButton } from 'react-aria-components/ToggleButton'
import type { ToggleButtonProps } from 'react-aria-components/ToggleButton'
import { stripClass, swatchClass, withSelection } from '../utils/selection'
import { SelectionPill, SelectionStrip } from './SelectionPill'

type ToggleProps = Omit<ToggleButtonProps, 'isSelected' | 'defaultSelected' | 'onChange' | 'isDisabled' | 'className' | 'children' | 'render' | 'slot' | 'style'> & {
  selected: boolean
  disabled?: boolean
  className?: string
  children?: ReactNode
  title?: string
}

/**
 * One pressable choice: React Aria's `ToggleButton`, so a button with `aria-pressed`, and the selection rule.
 * `SegmentedControl` renders these for a single choice; a toggle group (tags, filter chips) renders them directly.
 * The caller holds the choice and changes it in `onClick`. A key the caller handles still reaches the elements around
 * it, as a plain button's would.
 */
export function Segment({ selected, disabled = false, className, title, onKeyDown, children, ...rest }: ToggleProps) {
  return (
    <ToggleButton
      isSelected={selected}
      isDisabled={disabled}
      className={withSelection(selected, className)}
      render={(props) => <button {...props} title={title} />}
      onKeyDown={
        onKeyDown &&
        ((event) => {
          onKeyDown(event)
          event.continuePropagation()
        })
      }
      {...rest}
    >
      {selected && <SelectionPill />}
      {children}
    </ToggleButton>
  )
}

type SwatchProps = Omit<ToggleProps, 'children' | 'title'> & {
  /** The swatch's fill, as CSS (a swatch token from the palette). */
  color: string
}

/**
 * One colour choice of a single-select group of swatches: a round button filled with its own colour and
 * `aria-pressed`. The chosen swatch is ringed in the ink token; the fill never changes.
 */
export function Swatch({ selected, disabled = false, color, className, ...rest }: SwatchProps) {
  return <ToggleButton isSelected={selected} isDisabled={disabled} className={swatchClass(selected, className)} style={{ backgroundColor: color }} {...rest} />
}

export interface SegmentOption<T extends string | number> {
  value: T
  label: ReactNode
  testId?: string
  disabled?: boolean
}

type SegmentedControlProps<T extends string | number> = Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'role'> & {
  options: readonly SegmentOption<T>[]
  value: T
  onChange: (value: T) => void
  /** Layout classes for each segment (padding, size); the selection rule supplies the colours. */
  segmentClassName?: string
  /** The segments share one sunken strip, and the chosen one's fill slides along it. */
  strip?: boolean
}

/**
 * A single-select group (`role="group"`): one `aria-pressed` segment per option, exactly one selected. The
 * selected one carries the selection rule, never the primary button's fill.
 */
export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  segmentClassName,
  strip = false,
  className,
  ...group
}: SegmentedControlProps<T>) {
  const segments = options.map((option) => (
    <Segment
      key={String(option.value)}
      selected={option.value === value}
      disabled={option.disabled}
      data-testid={option.testId}
      onClick={() => onChange(option.value)}
      className={segmentClassName}
    >
      {option.label}
    </Segment>
  ))
  return (
    <div role="group" className={strip ? stripClass(className) : className} {...group}>
      {strip ? <SelectionStrip>{segments}</SelectionStrip> : segments}
    </div>
  )
}
