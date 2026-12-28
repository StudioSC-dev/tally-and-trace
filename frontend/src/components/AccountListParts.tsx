import type { ReactNode, RefObject } from 'react'
import type { PickerOption } from '@tally-trace/shared'
import { AccountMark } from './bankLogo/BankMark'
import { isCashAccount, shownBank } from './bankLogo/banks'
import { AccountNetworkMark } from './cardNetwork/CardNetworkMark'
import { Button } from './Button'
import { Icon } from './Icon'
import { markHolder, trapSheetTab } from './accountOverlay'
import { CloseButton } from './DialogHead'

/**
 * The logo slot, the name and its second line, the network logo, the currency and the check, as a row and the trigger
 * show them (STU-818; the account filter's rows too, STU-820).
 */
export function OptionLine({
  option,
  ordinal,
  label,
  selected,
  check,
  decorative,
  closed,
}: {
  option?: PickerOption
  ordinal: number | null
  label: string
  selected: boolean
  check: boolean
  /**
   * The text is hidden from assistive tech too: a row is named by its D7 name instead. The logos always are: the bank
   * is in the second line, and the trigger's name is its visible text.
   */
  decorative: boolean
  /** The closed field: no room is kept for a logo that isn't there, and the name is 16px on touch. A list keeps the room. */
  closed?: boolean
}) {
  const hidden = decorative || undefined
  const holder = markHolder(option)
  const detail = option?.detail ?? ''
  const ordinalText = ordinal === null ? '' : `(${ordinal})`
  return (
    <>
      {(!closed || isCashAccount(holder) || shownBank(holder) !== null) && (
        <span className="flex w-11 shrink-0 justify-center" aria-hidden="true" data-account-option-mark="">
          <AccountMark account={holder} size="meta" />
        </span>
      )}
      <span className="min-w-0 flex-1" aria-hidden={hidden}>
        <span className={`block truncate text-sm${closed ? ' account-words' : ''} ${selected ? 'font-semibold text-ink' : 'font-medium text-ink'}`} data-account-option-name="">
          {label}
        </span>
        {(detail !== '' || ordinalText !== '') && (
          // The bank line is cut short when it is too long; the ordinal never is, so it does not shrink.
          <span className="flex min-w-0 text-xs font-normal text-muted" data-account-option-detail="">
            {detail !== '' && <span className="min-w-0 truncate">{detail}</span>}
            {detail !== '' && ordinalText !== '' && ' '}
            {ordinalText !== '' && (
              <span className={`shrink-0 whitespace-nowrap${detail !== '' ? ' ml-1' : ''}`} data-account-option-ordinal="">
                {ordinalText}
              </span>
            )}
          </span>
        )}
      </span>
      {holder !== null && (
        <span className="flex shrink-0" aria-hidden="true">
          <AccountNetworkMark account={holder} size="meta" />
        </span>
      )}
      {option?.hint !== undefined && (
        <span className="shrink-0 text-xs font-medium text-muted" aria-hidden={hidden} data-account-option-currency="">
          {option.hint}
        </span>
      )}
      {check && (
        <span className="flex w-5 shrink-0 justify-center text-accent" aria-hidden={hidden} data-account-option-check="">
          {selected && <Icon name="check" />}
        </span>
      )}
    </>
  )
}

/**
 * The phone list: a modal bottom sheet titled with the field's name, holding the list, with a footer (a full-width
 * Done unless the caller gives its own). On the body (no surface's host) it stacks as a page dialog does (z-50), over
 * the app's navigation.
 */
export function AccountSheet({
  sheetRef,
  sheetId,
  titleId,
  label,
  onClose,
  onHost,
  footer,
  children,
}: {
  sheetRef: RefObject<HTMLDivElement | null>
  sheetId: string
  titleId: string
  label: string
  /** Done, the X and the scrim: closes the sheet and returns focus to the trigger. */
  onClose: () => void
  /** Whether the sheet is in a surface's overlay host rather than on the body. */
  onHost: boolean
  footer?: ReactNode
  children: ReactNode
}) {
  return (
    <div ref={sheetRef} data-account-select-sheet="" className={`fixed inset-0 ${onHost ? 'z-10' : 'z-50'}`}>
      <div className="absolute inset-0 bg-scrim/60" aria-hidden="true" onClick={onClose} />
      <div
        id={sheetId}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(event) => trapSheetTab(event, sheetRef.current)}
        className="absolute inset-x-0 bottom-0 flex flex-col rounded-t bg-surface shadow-overlay"
        style={{ maxHeight: '85vh' }}
      >
        <div className="flex items-start justify-between gap-4 px-4 pb-2 pt-4">
          <h2 id={titleId} className="min-w-0 text-lg font-semibold text-ink">
            {label}
          </h2>
          <CloseButton onClose={onClose} className="-my-2 -mr-2" />
        </div>
        {children}
        <div className="safe-area-bottom border-t border-line px-4 py-3">
          {footer ?? (
            <Button variant="primary" className="w-full" onClick={onClose} data-account-select-done="">
              Done
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
