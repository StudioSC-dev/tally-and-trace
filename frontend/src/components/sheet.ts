// What a sheet needs once it is there (STU-998), in a file of its own that comes after the page: `Dialog` asks for it. Until
// it is here a sheet stands where the stylesheet puts it, and is closed by its button.
import { isWide } from '../hooks/useTopBar'
import { awaitSecond, watchPresses } from './doublePress'
import { holdForPress } from './heldPress'
import { fitToView, keepToastRoom, measureHead } from './sheetPlace'
import { pullSheet } from './sheetPull'
import type { LatestDialog } from './sheetPull'

watchPresses()

/** Attaches it to an open window, whose panel is in `middle`. `atEdge` is the entry form. Returns what ends it. */
export function attachSheet(middle: HTMLElement, atEdge: boolean, latest: LatestDialog): () => void {
  // It comes up under the finger that opened it.
  if (!isWide()) awaitSecond()
  const ends = [fitToView(middle, atEdge), keepToastRoom(middle), measureHead(middle), holdForPress(middle), pullSheet(middle, latest)]
  return () => ends.forEach((end) => end())
}
