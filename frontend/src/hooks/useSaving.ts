import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * One save at a time (STU-1003). `save` runs the work unless a run is already going: the lock is a ref, so a second press
 * in the same instant is turned away before anything has been drawn. `saving` is for the pending button. Pass `false`
 * while the form is closed, and it is opened again not saving.
 */
export function useSaving(open = true) {
  const lock = useRef<object | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (open) return
    lock.current = null
    setSaving(false)
  }, [open])
  const save = useCallback(async (work: () => Promise<unknown>): Promise<void> => {
    if (lock.current) return
    const own = {}
    lock.current = own
    setSaving(true)
    try {
      await work()
    } finally {
      // A form closed since has let this run go, and may hold another.
      if (lock.current === own) {
        lock.current = null
        setSaving(false)
      }
    }
  }, [])
  const isSaving = useCallback(() => lock.current !== null, [])
  return { saving, save, isSaving }
}
