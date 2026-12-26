// The entry form while it can't be shown (STU-990): an outline until the code and the lists are here, or why there is no
// form and the way on. It has the form's panel, title and places, so the form takes its place without a move.
import { useEffect } from 'react'
import { Link } from '@tanstack/react-router'
import { lastChoices } from '../store/places'
import { Button, buttonClass } from './Button'
import { EmptyState } from './EmptyState'
import { leaveEntryForms } from './entryFormMoves'
import { EntryFooter, EntryPanel } from './EntryPanel'
import { DATE_AND_TAGS, ENTRY_FIELDS, RECENT_PLACE } from './entryPlace'
import { Skeleton } from './Loading'
import { focusOpenDialog } from './openDialogs'

/** `code`: the form's file didn't come. `lists`: its accounts or categories didn't. `nobody`: no account to add to. */
export type EntryFormStep = 'loading' | 'code' | 'lists' | 'nobody'

export const CODE_FAILED = 'The form could not be loaded. Check your connection, then reload.'
export const LISTS_FAILED = 'Your accounts and categories could not be loaded. Check your connection, then try again.'
const NOBODY = 'You have no account you can add to yet. You can create one in Accounts.'

/** A field's place: its label and its control. */
const Field = ({ control = 'h-10' }: { control?: string }) => (
  <div>
    <Skeleton className="mb-3 h-4 w-24" />
    <Skeleton className={`${control} w-full`} />
  </div>
)

/** The form's fields and buttons in their places, so nothing moves when they come. */
function Outline() {
  return (
    <>
      <div className={ENTRY_FIELDS} data-entry-fields="" data-testid="entry-form-outline">
        <p role="status" className="sr-only">Loading</p>
        <div className="space-y-5">
          <Skeleton className="h-11 w-full" />
          <Field control="h-18" />
          <div className={RECENT_PLACE}>
            {[0, 1, 2].map((entry) => <Skeleton key={entry} className="h-full" />)}
          </div>
          <Field />
          <Field />
          <Field />
          <div className={DATE_AND_TAGS}>
            <Field />
            <Field />
          </div>
          <Skeleton className="h-11 w-full" />
        </div>
      </div>
      <EntryFooter>
        <Button variant="primary" disabled className="min-h-11 flex-1">Save</Button>
        <Button variant="secondary" disabled className="min-h-11 flex-1">Save, add another</Button>
      </EntryFooter>
    </>
  )
}

interface EntryFormWaitProps {
  step: EntryFormStep
  onClose: () => void
  onTryAgain: () => void
  returnFocus: () => HTMLElement | null | undefined
}

export function EntryFormWait({ step, onClose, onTryAgain, returnFocus }: EntryFormWaitProps) {
  const goElsewhere = () => {
    leaveEntryForms()
    onClose()
  }
  // Try again goes as it is pressed: the focus stays in the dialog.
  useEffect(focusOpenDialog, [step])
  return (
    <EntryPanel title="Add entry" values={null} onClose={onClose} returnFocus={returnFocus} aria-busy={step === 'loading' ? 'true' : undefined}>
      {step === 'loading' ? <Outline /> : (
        <div className={ENTRY_FIELDS}>
          {step === 'code' && <EmptyState role="alert" message={CODE_FAILED} action={{ label: 'Reload', onClick: () => window.location.reload() }} />}
          {step === 'lists' && <EmptyState role="alert" message={LISTS_FAILED} action={{ label: 'Try again', onClick: onTryAgain }} />}
          {step === 'nobody' && (
            <div role="alert" className="space-y-3">
              <p className="text-base text-body">{NOBODY}</p>
              {/* Closed by hand too: on Accounts itself the link leaves for nowhere. */}
              <Link to="/accounts" search={() => lastChoices('/accounts')} state={{ fromTab: true }} onClick={goElsewhere} className={buttonClass('primary')} data-variant="primary">
                Go to Accounts
              </Link>
            </div>
          )}
        </div>
      )}
    </EntryPanel>
  )
}
