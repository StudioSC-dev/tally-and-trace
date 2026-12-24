import { createContext, useContext } from 'react'

/** What a button that opens the form for a new entry is given: the form's file is fetched as the press approaches. */
export interface EntryFormButton {
  onClick: () => void
  onHoverStart: () => void
  onFocus: () => void
  onPressStart: () => void
}

/** Provided by `EntryFormProvider` (components/EntryForm.tsx), mounted in Layout's signed-in branch. */
export const EntryFormContext = createContext<EntryFormButton | null>(null)
export const EntryFormAskedContext = createContext(false)

/** Outside the provider, as a page is for a moment on signing out, there is no form to open. Rendering works, as with `useToast`. */
const outsideProvider: EntryFormButton = {
  onClick: () => {
    throw new Error('useEntryForm must be used inside EntryFormProvider')
  },
  onHoverStart: () => undefined,
  onFocus: () => undefined,
  onPressStart: () => undefined,
}

/** The one form for a new entry (STU-990), from any page: `<Button {...useEntryForm()}>`. */
export function useEntryForm(): EntryFormButton {
  return useContext(EntryFormContext) ?? outsideProvider
}

/** The form was asked for and is not on screen yet: a page opens nothing by itself in its place. */
export const useEntryFormAsked = (): boolean => useContext(EntryFormAskedContext)
