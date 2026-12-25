import { useState } from 'react'
import { settlementReasonText } from '@tally-trace/shared'
import type { Settlement } from '@tally-trace/shared'
import { useGetEntryAutoPostPreviewQuery, useGetLoanAutoPostPreviewQuery } from '../store/api'
import { useAutopayActions } from './useAutopayActions'
import type { AutopaySubject } from './useAutopayActions'
import { useSaving } from './useSaving'

/**
 * Autopay or manual for a cash entry or a loan, and its change on its own (not with a Save): what a loan's Autopay
 * switch shows. Turning on asks the server first: a block comes back in plain words (`block`) and
 * nothing is sent; missed payments are confirmed with their count and post on confirm; Cancel posts nothing. `enabled`
 * after a change is the flag the server returned.
 */
export function useSettlement(subject: AutopaySubject, settlement: Settlement) {
  const { turnOn, turnOff } = useAutopayActions()
  // The flag the last change returned, trusted only while the prop it was made against has not moved on.
  const [seen, setSeen] = useState<{ from: Settlement; enabled: boolean } | null>(null)
  const { saving: busy, save } = useSaving()
  const [error, setError] = useState<string | null>(null)
  const enabled = seen !== null && seen.from === settlement ? seen.enabled : settlement === 'autopay'

  // What turning it on would do, read while it is off so a block shows before anyone clicks.
  const skip = enabled
  const entryPreview = useGetEntryAutoPostPreviewQuery(subject.id, { skip: skip || subject.kind !== 'entry', refetchOnMountOrArgChange: true })
  const loanPreview = useGetLoanAutoPostPreviewQuery(subject.id, { skip: skip || subject.kind !== 'loan', refetchOnMountOrArgChange: true })
  const preview = subject.kind === 'entry' ? entryPreview.currentData : loanPreview.currentData
  const block = !enabled && preview?.block ? settlementReasonText(preview.block) : null

  const change = () =>
    save(async () => {
      setError(null)
      const outcome = await (enabled ? turnOff(subject) : turnOn(subject))
      if (outcome.error !== null) setError(outcome.error)
      else if (outcome.enabled !== null) setSeen({ from: settlement, enabled: outcome.enabled })
    })

  return { enabled, busy, error, block, change }
}

/** What each setting does, as its control says it. */
export const settlementHint = (enabled: boolean): string =>
  enabled ? 'Posts by itself on each due date.' : 'Waits for you to record each payment.'
