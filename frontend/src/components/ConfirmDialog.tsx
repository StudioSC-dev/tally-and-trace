import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { useRouter, useRouterState } from '@tanstack/react-router'
import { createConfirmFlow } from '@tally-trace/shared'
import type { ConfirmRequest } from '@tally-trace/shared'
import { ConfirmContext } from '../hooks/useConfirm'
import { apiErrorMessage } from '../utils/apiError'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { focusOpenDialog } from './openDialogs'

// The one in-app confirm dialog (STU-410), in place of the browser's confirm. Rendered
// once, in Layout's signed-in branch, outside every page's React tree, so its Tab and
// Escape never reach the dialog under it. Its promise semantics live in
// @tally-trace/shared `createConfirmFlow`; this file is the DOM side: the shared dialog,
// where focus goes, and the lifecycle cancels.

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [flow] = useState(() => createConfirmFlow(apiErrorMessage))
  const view = useSyncExternalStore(flow.subscribe, flow.get)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const router = useRouter()
  const titleId = useId()
  const messageId = useId()

  // The opener is read at the request itself: a running action may blur it later.
  const ask = useCallback(
    (req: ConfirmRequest) => {
      if (!flow.get().open) openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      return flow.request(req)
    },
    [flow],
  )

  // Sign-out unmounts the provider: settle any open request (false), even one whose action is running.
  useEffect(() => () => flow.cancel(), [flow])

  // A move to another page settles it too. Pathname only: a search-param write on the
  // same page (an edit link's cleanup, a month filter) leaves it open.
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const shownPath = useRef(pathname)
  useEffect(() => {
    if (shownPath.current === pathname) return
    shownPath.current = pathname
    flow.cancel()
  }, [pathname, flow])

  // A running action disables Cancel and leaves the confirm button pending, keeping its focus; when a refusal ends
  // that, focus goes back to Cancel, or inside the dialog if it had dropped to the body.
  const open = view.open
  const pending = open && view.pending
  const wasPending = useRef(false)
  useEffect(() => {
    if (wasPending.current && !pending && open) {
      if (document.activeElement === confirmRef.current) cancelRef.current?.focus()
      else focusOpenDialog()
    }
    wasPending.current = pending
  }, [pending, open])

  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      {view.open && (
        <Dialog
          question
          role="alertdialog"
          values={null}
          onClose={() => flow.dismiss()}
          closesOutside
          busy={view.pending}
          initialFocus={cancelRef}
          returnFocus={() => openerRef.current}
          aria-labelledby={titleId}
          aria-describedby={messageId}
          aria-busy={view.pending ? 'true' : undefined}
          overlayTestId="confirm-dialog-overlay"
          data-testid="confirm-dialog"
        >
          <h2 id={titleId} className="text-lg font-semibold wrap-anywhere text-ink" data-testid="confirm-dialog-title">
            {view.request.title}
          </h2>
          <p id={messageId} className="text-sm wrap-anywhere text-body" data-testid="confirm-dialog-message">
            {view.request.message}
          </p>
          {view.request.link && (
            <a
              href={view.request.link.to}
              className="tap-target inline-block text-sm text-ink underline pointer-coarse:inline-flex pointer-coarse:items-center"
              data-testid="confirm-dialog-link"
              onClick={(event) => {
                event.preventDefault()
                if (view.pending) return
                const { to } = view.request.link ?? { to: '' }
                flow.dismiss()
                router.history.push(to)
              }}
            >
              {view.request.link.label}
            </a>
          )}
          {view.error && (
            <p role="alert" data-testid="confirm-dialog-error" className="text-sm text-danger">
              {view.error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="quiet"
              ref={cancelRef}
              onClick={() => flow.dismiss()}
              disabled={view.pending}
              data-testid="confirm-dialog-cancel"
            >
              {view.request.cancelLabel ?? 'Cancel'}
            </Button>
            <Button
              variant={view.request.tone === 'default' ? 'primary' : 'danger'}
              ref={confirmRef}
              onClick={() => flow.accept()}
              pending={view.pending}
              pendingLabel={view.request.pendingLabel ?? 'Working…'}
              data-testid="confirm-dialog-confirm"
            >
              {view.request.confirmLabel}
            </Button>
          </div>
        </Dialog>
      )}
    </ConfirmContext.Provider>
  )
}
