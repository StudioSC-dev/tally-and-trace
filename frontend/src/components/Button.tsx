import { forwardRef, useContext } from 'react'
import type { AriaAttributes, ReactNode } from 'react'
import { Button as AriaButton } from 'react-aria-components/Button'
import type { ButtonProps as AriaButtonProps } from 'react-aria-components/Button'
import { ProgressBarContext } from 'react-aria-components/ProgressBar'

/** The four button variants in docs/design-system.md ("Button"). */
export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger'

/** Written out in full so Tailwind keeps each variant's rules (it drops a class it cannot find in the source). */
const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: 'button-primary',
  secondary: 'button-secondary',
  quiet: 'button-quiet',
  danger: 'button-danger',
}

/**
 * A variant's class names, followed by the caller's layout classes. `Button` uses it; a link styled as a button
 * uses it directly and sets `data-variant` itself. The colours live in `.button` and `.button-<variant>` in
 * assets/index.css; the caller's classes set layout only (width, padding, text size).
 */
// eslint-disable-next-line react-refresh/only-export-components -- the helper is the one button path for links
export const buttonClass = (variant: ButtonVariant, className?: string): string =>
  `button ${VARIANT_CLASS[variant]}${className ? ` ${className}` : ''}`

type ButtonProps = Omit<AriaButtonProps, 'isDisabled' | 'isPending' | 'className' | 'children' | 'render' | 'slot'> & {
  variant: ButtonVariant
  disabled?: boolean
  className?: string
  children?: ReactNode
  title?: string
  'aria-busy'?: AriaAttributes['aria-busy']
  'aria-disabled'?: AriaAttributes['aria-disabled']
  /**
   * Its work is under way: it reads `pendingLabel` at the size it had, says it is unavailable and ignores presses. It
   * stays focused and is not `disabled`. A form can still be sent by Enter in a field, so the handler holds its own
   * lock (`useSaving`).
   */
  pending?: boolean
  pendingLabel?: string
}

/** The words of a working button, over its own, which keep their room unseen. */
function PendingLabel({ children }: { children: string }) {
  // The library names the button by this id as well when an `aria-label` would otherwise hide the words.
  const progress = useContext(ProgressBarContext)
  return (
    <span id={progress && 'id' in progress ? progress.id : undefined} className="absolute inset-0 flex items-center justify-center whitespace-nowrap">
      {children}
    </span>
  )
}

/**
 * Every action button: React Aria's `Button` in one of the four variants, with its hover and disabled states,
 * `data-variant` for tests and `type="button"` unless the caller asks for `submit`. Selection controls are not
 * buttons in this sense: they use `Segment`, `SegmentedControl` or `Tabs`.
 *
 * React Aria drops `title`, `aria-busy` and `aria-disabled`, so they are put back on the element itself, without
 * wiping what it sets itself while pending.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant, type = 'button', disabled = false, className, title, 'aria-busy': busy, 'aria-disabled': ariaDisabled, 'aria-label': label, pending = false, pendingLabel = 'Saving…', children, ...rest },
  ref,
) {
  return (
    <AriaButton
      ref={ref}
      type={type}
      isDisabled={disabled}
      isPending={pending}
      data-variant={variant}
      // While it works its name is the working words alone, not the label it had.
      aria-label={pending ? undefined : label}
      className={buttonClass(variant, pending ? `relative${className ? ` ${className}` : ''}` : className)}
      render={(props) => <button {...props} title={title} aria-busy={busy ?? props['aria-busy']} aria-disabled={ariaDisabled ?? props['aria-disabled']} />}
      {...rest}
    >
      {pending ? (
        <>
          {/* A box of its own, so that unseen really is out of the name: text straight inside `contents` still counts to some tools. */}
          <span className="invisible inline-flex items-center justify-center gap-[inherit]">{children}</span>
          <PendingLabel>{pendingLabel}</PendingLabel>
        </>
      ) : (
        children
      )}
    </AriaButton>
  )
})
