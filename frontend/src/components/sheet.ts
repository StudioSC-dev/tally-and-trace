// What a sheet needs once it is there (STU-998), in a file of its own that comes after the page: `Dialog` asks for it. Until
// it is here a sheet stands where the stylesheet puts it, and is closed by its button.
import { holdForPress } from './heldPress'
import { fitToView, keepToastRoom, measureHead } from './sheetPlace'

/** Attaches it to an open window, whose panel is in `middle`. `atEdge` is the entry form. Returns what ends it. */
export function attachSheet(middle: HTMLElement, atEdge: boolean): () => void {
  const ends = [fitToView(middle, atEdge), keepToastRoom(middle), measureHead(middle), holdForPress(middle)]
  return () => ends.forEach((end) => end())
}
