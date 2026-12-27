// What a sheet needs once it is there (STU-998), in a file of its own that comes after the page: `Dialog` asks for it. Until
// it is here a sheet stands where the stylesheet puts it, and is closed by its button.
import { isWide } from '../hooks/useTopBar'
import { awaitSecond, watchPresses } from './doublePress'
import { holdForPress } from './heldPress'
import { onDialogOpened, topDialog } from './openDialogs'
import { fitToView, keepToastRoom, measureHead, passFocusOn } from './sheetPlace'
import { pullSheet } from './sheetPull'
import type { LatestDialog } from './sheetPull'

watchPresses()
// A sheet comes up under the finger that opened it. One that was there before this file has been seen, and a press on it is
// meant. A question minds its own.
onDialogOpened(() => {
  if (!isWide() && !topDialog()?.cancel) awaitSecond()
})

/** Attaches it to an open window, whose panel is in `middle`. `atEdge` is the entry form. Returns what ends it. */
export function attachSheet(middle: HTMLElement, atEdge: boolean, latest: LatestDialog): () => void {
  const ends = [fitToView(middle, atEdge), keepToastRoom(middle), measureHead(middle), passFocusOn(middle), holdForPress(middle), pullSheet(middle, latest)]
  return () => ends.forEach((end) => end())
}
