import { useEffect, useRef } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { useWindowCode } from '../hooks/useWindowCode'
import { pageCode } from '../store/pageCode'
import type { CurrencyCode } from '../utils/currency'
import { Icon } from './Icon'
import { SegmentedControl } from './SegmentedControl'

interface Props {
  currencies: CurrencyCode[] | undefined
  value: CurrencyCode
  onChange: (currency: CurrencyCode) => void
  /** Layout classes for each segment; the dashboard header narrows them on a phone. */
  segmentClassName?: string
  /**
   * On a phone, more than two currencies show as one bounded list instead of segments, which would not fit
   * the row (the dashboard header). From `sm` up, and with two currencies, the segments stay.
   */
  compactOnPhone?: boolean
  /** With `compactOnPhone`, how many currencies still show as segments there: two, or fewer in a fuller row. */
  phoneSegments?: number
}

/** `Select`, a file of its own: Home doesn't wait for it. */
const selectCode = pageCode(() => import('./Select'))

/**
 * The currencies as a list. Until the code of `Select` is here, which is asked for once this is drawn, the closed field
 * looks the same, and a press opens the list as soon as it comes.
 */
function CurrencyList({ currencies, value, onChange }: { currencies: CurrencyCode[]; value: CurrencyCode; onChange: (currency: CurrencyCode) => void }) {
  const field = useRef<HTMLButtonElement>(null)
  const { page, Window, opening, show, close } = useWindowCode(selectCode)
  useEffect(() => void selectCode.ask(), [])
  // As an open list does, a press that waits for the list goes with the address and the width, which may hide the field.
  const href = useRouterState({ select: (s) => s.location.href })
  useEffect(close, [href, close])
  useEffect(() => {
    if (!opening) return
    const width = window.innerWidth
    const onResize = () => {
      if (window.innerWidth !== width) close()
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [opening, close])
  const looks = { className: 'select-field focus-ring w-auto shrink-0 sm:hidden', 'data-testid': 'currency-select' }
  if (page)
    return (
      <page.Select
        {...looks}
        label="Currency"
        value={value}
        onChange={(picked) => onChange(picked as CurrencyCode)}
        choices={currencies.map((currency) => ({ value: currency, label: currency }))}
        defaultOpen={Window !== undefined}
        autoFocus={document.activeElement === field.current}
      />
    )
  return (
    <button
      {...looks}
      ref={field}
      type="button"
      className={`select-button ${looks.className}`}
      aria-label={`Currency ${value}`}
      aria-haspopup="listbox"
      aria-expanded={false}
      aria-busy={opening}
      data-select=""
      data-value={value}
      onClick={show}
      onKeyDown={(event) => {
        if (/^Arrow(Up|Down)$/.test(event.key)) {
          event.preventDefault()
          show()
        }
      }}
    >
      <span data-select-words="">{value}</span>
      <Icon name="caret-down" />
    </button>
  )
}

/** A segmented control over the currencies a projection holds; hidden when there is only one. */
export function CurrencyControl({ currencies, value, onChange, segmentClassName = 'px-4 py-1.5 text-sm', compactOnPhone = false, phoneSegments = 2 }: Props) {
  if (!currencies || currencies.length <= 1) return null
  const asSelect = compactOnPhone && currencies.length > phoneSegments
  return (
    <>
      {asSelect && (
        <CurrencyList currencies={currencies} value={value} onChange={onChange} />
      )}
      <SegmentedControl
        strip
        className={`${asSelect ? 'hidden sm:flex' : 'flex'} space-x-1 p-1 self-start`}
        aria-label="Currency"
        data-testid="currency-control"
        options={currencies.map((currency) => ({ value: currency, label: currency }))}
        value={value}
        onChange={onChange}
        segmentClassName={segmentClassName}
      />
    </>
  )
}
