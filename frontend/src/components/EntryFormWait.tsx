// The Add transaction dialog while its form can't be shown (STU-990): an outline until the code and the lists are here,
// or why there is no form and the way on. It has the form's title, width and Close, so the form takes its place without
// a move.
import { useEffect, useId } from 'react'
import { Link } from '@tanstack/react-router'
import { lastChoices } from '../store/places'
import { buttonClass } from './Button'
import { Dialog } from './Dialog'
import { EmptyState } from './EmptyState'
import { leaveEntryForms, showEntryForm } from './entryFormMoves'
import { Icon } from './Icon'
import { Skeleton } from './Loading'
import { focusOpenDialog } from './openDialogs'

/** `code`: the form's file didn't come. `lists`: its accounts or categories didn't. `nobody`: no account to add to. */
export type EntryFormStep = 'loading' | 'code' | 'lists' | 'nobody'

export const CODE_FAILED = 'The form could not be loaded. Check your connection, then reload.'
export const LISTS_FAILED = 'Your accounts and categories could not be loaded. Check your connection, then try again.'
const NOBODY = 'You have no account you can add to yet. You can create one in Accounts.'

/** The form's fields, about as tall as they are, so its title stays put when they come. */
function Outline() {
  return (
    <>
      <p role="status" className="sr-only">Loading</p>
      <div className="space-y-5" data-testid="entry-form-outline">
        {Array.from({ length: 10 }, (_, field) => (
          <div key={field} className="space-y-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-12 w-full" />
          </div>
        ))}
      </div>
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
  const titleId = useId()
  const goElsewhere = () => {
    leaveEntryForms()
    onClose()
  }
  // Try again goes as it is pressed: the focus stays in the dialog.
  useEffect(focusOpenDialog, [step])
  return (
    <Dialog
      onClose={onClose}
      returnFocus={returnFocus}
      moves={showEntryForm}
      aria-labelledby={titleId}
      aria-busy={step === 'loading' ? 'true' : undefined}
      width="max-w-xl"
      className="dialog-pad"
    >
      <div className="mb-4 flex items-start justify-between">
        <div>
          <h2 id={titleId} className="text-xl font-semibold text-ink">Add transaction</h2>
          {step === 'loading' && <p className="mt-1 text-sm text-muted">Log income, expenses, and projections to keep budgets on track.</p>}
        </div>
        <button type="button" onClick={onClose} className="tap-target text-muted transition-colors duration-200 hover:text-body" aria-label="Close transaction modal">
          <Icon name="close" />
        </button>
      </div>
      {step === 'loading' && <Outline />}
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
    </Dialog>
  )
}
