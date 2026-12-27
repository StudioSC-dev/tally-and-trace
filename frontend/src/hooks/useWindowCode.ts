import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { CODE_FAILED } from '../components/EntryFormWait'
import { onDialogOpened } from '../components/openDialogs'
import type { PageCode } from '../store/pageCode'
import { useOnLeave } from './useOnLeave'
import { useToast } from './useToast'

/**
 * A window whose code is a file of its own, asked for as the press approaches: give `fetch` to its button's
 * `onHoverStart` and `onFocus`. `Window` is there while it is open and its code has come, `opening` while it is waited for,
 * and `page` is its code, open or not.
 */
export function useWindowCode<T>(code: PageCode<T>) {
  const [open, setOpen] = useState(false)
  const { page, failure } = useSyncExternalStore(code.subscribe, code.snapshot)
  const say = useToast()
  const close = useCallback(() => setOpen(false), [])
  const opening = open && page === undefined
  // Whoever leaves, or opens something else, before the window is there does not meet it later.
  useOnLeave(close)
  useLayoutEffect(() => (opening ? onDialogOpened(close) : undefined), [opening, close])
  useEffect(() => {
    if (!opening || !failure) return
    close()
    say(CODE_FAILED)
  }, [opening, failure, close, say])
  const fetch = () => void code.ask()
  const show = () => {
    // An earlier failure is no answer to this press.
    code.forget()
    fetch()
    setOpen(true)
  }
  return { Window: open ? page : undefined, page, opening, fetch, show, close }
}
