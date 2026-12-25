// An account's row turning into its page, and the page into the row (STU-995). The page that opens is there first: it
// can be read, pressed and scrolled from the start. What moves is a picture over it, which nothing but the eye finds.
import { MOTION, move } from '../../utils/motion'
import { copyOf } from '../entryFormMoves'

/** What goes along, and what finds it on the row and on the page. In the picture each has its name in `data-part`. */
const PARTS = {
  tile: '[data-part="tile"]',
  logo: '[data-account-name-line] [data-account-mark]',
  name: '[data-part="name"]',
  network: ':is([data-account-name-line], [data-cell="balance"]) [data-card-network]',
  type: '[data-part="type"]',
  balance: '[data-part="balance"]',
} as const
type PartName = keyof typeof PARTS
type Part = HTMLElement | SVGElement
const NAMES = Object.keys(PARTS) as PartName[]
const isText = (name: PartName): boolean => name === 'name' || name === 'type' || name === 'balance'

/** Where a part is on the screen, by the start of a text's first line, and the styles that give it its size and colour. */
interface Place {
  left: number
  top: number
  look: Record<string, string>
}
type Places = Map<PartName, Place>

const partsOf = (within: Element): Map<PartName, Part> =>
  new Map(NAMES.flatMap((name) => {
    const part = within.querySelector<Part>(PARTS[name])
    return part ? [[name, part] as const] : []
  }))

function linesOf(part: Part): DOMRectList {
  const text = document.createRange()
  text.selectNodeContents(part)
  return text.getClientRects()
}
const startOf = (name: PartName, part: Part): DOMRect => (isText(name) && linesOf(part)[0]) || part.getBoundingClientRect()

function placeOf(name: PartName, part: Part): Place {
  const { left, top, width, height } = startOf(name, part)
  const { padding, color, fontSize, lineHeight, letterSpacing, display } = getComputedStyle(part)
  if (!isText(name)) return { left, top, look: { width: `${width}px`, height: `${height}px`, padding } }
  const look: Place['look'] = { color, fontSize, lineHeight, letterSpacing: letterSpacing === 'normal' ? '0px' : letterSpacing }
  if (name === 'name') {
    // It wraps where it did: in the width of its lines, the first one starting after the logo on a row. A name on one
    // line gets a pixel to spare, so it never wraps on the way.
    const lines = (display === 'inline' ? (part.parentElement ?? part) : part).getBoundingClientRect()
    look.width = `${lines.width + (linesOf(part).length === 1 ? 1 : 0)}px`
    look.textIndent = `${left - lines.left}px`
  }
  return { left, top, look }
}

const placesIn = (within: Element): Places => new Map([...partsOf(within)].map(([name, part]) => [name, placeOf(name, part)]))

/** A still copy of a part, which `frameAt` puts in its place. A text is its letters alone. */
function pictureOf(name: PartName, part: Part): Part {
  let picture: Part
  if (isText(name)) {
    const { fontWeight, fontVariantNumeric } = getComputedStyle(part)
    picture = document.createElement('span')
    picture.textContent = part.textContent
    Object.assign(picture.style, { display: 'block', fontWeight, fontVariantNumeric, whiteSpace: name === 'name' ? 'normal' : 'nowrap', overflowWrap: 'anywhere' })
  } else {
    picture = copyOf(part)
  }
  Object.assign(picture.style, { position: 'absolute', left: '0', top: '0', margin: '0', maxWidth: 'none' })
  picture.dataset.part = name
  return picture
}

/** What draws the picture of a part at `place`. Call it while nothing moves the picture. A text changes its font size, never its scale. */
function frameAt(name: PartName, picture: Part, { left, top, look }: Place): Keyframe {
  const style = picture.style.cssText
  Object.assign(picture.style, look)
  const now = startOf(name, picture)
  picture.style.cssText = style
  return { ...look, transform: `translate(${left - now.left}px, ${top - now.top}px)` }
}

interface Box {
  left: number
  top: number
  width: number
  height: number
}
const boxOf = (element: Element): Box => {
  const { left, top, width, height } = element.getBoundingClientRect()
  return { left, top, width, height }
}
/** What a row opens into: as wide as the page and as tall as the window. */
const pageBox = (root: Element): Box => ({ ...boxOf(root.firstElementChild ?? root), top: 0, height: window.innerHeight })

/** What is on the screen of an account that is about to open or close, or that is on its way. */
export interface Seen {
  places: Places
  box: Box
  /** How much of the row's own surface shows, and of the page around the parts. */
  surface?: string
  rest?: string
}

export const seenOnRow = (row: Element): Seen => ({ places: placesIn(row), box: boxOf(row) })
export const seenOnPage = (root: Element): Seen => ({ places: placesIn(root), box: pageBox(root) })

/** A copy of an account's page as it is, without the parts that go back to the row. Take it before the page goes. */
export function pictureOfPage(root: Element): HTMLElement | undefined {
  const page = root.firstElementChild
  if (!page) return undefined
  const picture = copyOf(page)
  for (const part of partsOf(picture).values()) {
    part.style.visibility = 'hidden'
    delete part.dataset.part
  }
  const { left, top, width } = boxOf(page)
  Object.assign(picture.style, { position: 'absolute', left: `${left}px`, top: `${top}px`, width: `${width}px` })
  picture.dataset.accountLeft = ''
  return picture
}

export interface AccountMove {
  /** What is on the screen now, or nothing once it has ended. */
  seen: () => Seen | undefined
  /** Ends it at once and leaves nothing behind. It ends by itself too. */
  end: () => void
}

interface Going {
  from: Seen
  /** What it opens into or closes to, or nothing once the account has gone from the page. */
  find: () => Element | undefined
  /** Where pages show. */
  root: HTMLElement
  /** The page that closes. An account opens when there is none. */
  left?: HTMLElement
  /** What takes its place at once. */
  over: () => boolean
}

const steady = { ms: MOTION.account.ms, easing: 'linear' }

/** Moves an account from where it was seen to where it is now. Nothing waits for it. */
export function moveAccount({ from, find, root, left, over }: Going): AccountMove | undefined {
  const target = find()
  const main = root.parentElement
  if (!target || !main || !target.querySelector(PARTS.name)) return undefined
  const { opening, closing } = MOTION.account
  const running: Animation[] = []
  /** Runs for the whole time, and is held at its ends. */
  const run = (element: Element, frames: Keyframe[], timing: { ms: number; easing: string } = MOTION.account): Animation => {
    const animation = move(element, frames, timing, 'both')
    running.push(animation)
    return animation
  }
  const aim = (animation: Animation, frames: Keyframe[]): void => (animation.effect as KeyframeEffect).setKeyframes(frames)

  // On the page and not on the window, so that it goes along when the page is scrolled. Under the fixed bars.
  const layer = document.createElement('div')
  layer.dataset.accountMove = ''
  layer.setAttribute('aria-hidden', 'true')
  layer.inert = true
  layer.className = 'pointer-events-none absolute inset-x-0 top-0 z-40 h-full min-h-screen overflow-hidden'
  main.append(layer)
  const origin = boxOf(layer)
  /** How far the layer has gone with the page since then: what was seen first goes along. */
  const gone = (): { x: number; y: number } => {
    const { left, top } = layer.getBoundingClientRect()
    return { x: left - origin.left, y: top - origin.top }
  }

  /** A place on the screen, as one on the layer. */
  const onLayer = ({ left, top, width, height }: Box): Box => {
    const { x, y } = gone()
    return { left: left - origin.left - x, top: top - origin.top - y, width, height }
  }
  const boxNow = (place: Element): Box => onLayer(left ? boxOf(place) : pageBox(root))
  const start = onLayer(from.box)
  const edges = ({ left, top, width, height }: Box): Keyframe => ({ left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` })
  const surface = document.createElement('div')
  surface.dataset.accountSurface = ''
  surface.className = 'absolute rounded border border-line bg-surface'
  const surfaceFrames = (to: Box): Keyframe[] => [{ ...edges(start), opacity: from.surface ?? (left ? 0 : 1) }, { ...edges(to), opacity: left ? 1 : 0 }]

  // The page that closes is on a ground of its own, cut to the surface, so the list shows around it.
  const ground = document.createElement('div')
  const cut = (box: Box): Keyframe => ({
    clipPath: `inset(${box.top}px ${origin.width - box.left - box.width}px ${origin.height - box.top - box.height}px ${box.left}px round var(--radius))`,
  })
  let cutting: Animation | undefined
  if (left) {
    ground.className = 'absolute left-0 top-0 bg-paper'
    Object.assign(ground.style, { width: `${origin.width}px`, height: `${origin.height}px` })
    Object.assign(left.style, { left: `${parseFloat(left.style.left) - origin.left}px`, top: `${parseFloat(left.style.top) - origin.top}px` })
    ground.append(left)
    layer.append(ground)
    run(left, [{ opacity: from.rest ?? 1 }, { opacity: 0, offset: closing.rest }, { opacity: 0 }], steady)
    cutting = run(ground, [cut(start), cut(boxNow(target))])
  } else {
    const rest = from.rest ?? 0
    run(root, [{ opacity: rest }, { opacity: rest, offset: opening.rest }, { opacity: 1 }], steady)
  }
  layer.append(surface)
  const growing = run(surface, surfaceFrames(boxNow(target)))

  interface Traveller {
    picture: Part
    /** The part it goes to, which waits unseen: the picture is over it. */
    part: Part
    /** What it was last sent to. */
    aimed: string
    path: Animation
    colour?: Animation
  }
  const travellers = new Map<PartName, Traveller>()
  /** A new traveller goes from where it was seen. One that has set out goes on, to where its part is now. */
  const arrange = (): void => {
    const place = find()
    const parts = place ? partsOf(place) : new Map<PartName, Part>()
    if (!place || !parts.has('name')) return end()
    const { x, y } = gone()
    for (const [name, part] of parts) {
      const seen = from.places.get(name)
      if (!seen) continue
      const to = placeOf(name, part)
      const aimed = JSON.stringify([to, part.textContent])
      const before = travellers.get(name)
      if (before?.part === part && before.aimed === aimed) continue
      const picture = before?.picture ?? pictureOf(name, part)
      if (!before) layer.append(picture)
      if (isText(name) && picture.textContent !== part.textContent) picture.textContent = part.textContent
      const path = before?.path ?? run(picture, [])
      aim(path, [])
      const frames = [frameAt(name, picture, { ...seen, left: seen.left + x, top: seen.top + y }), frameAt(name, picture, to)]
      const traveller: Traveller = { picture, part, aimed, path, colour: before?.colour }
      if (name === 'balance') {
        // In one step, when the ground under it is half there: mixed, it would match the ground for a moment and be gone.
        const step = left ? closing.colour : opening.colour
        const [first, last] = [seen.look.color, to.look.color]
        const colours = [{ color: first }, { color: first, offset: step }, { color: last, offset: step }, { color: last }]
        for (const frame of frames) delete frame.color
        if (traveller.colour) aim(traveller.colour, colours)
        else traveller.colour = run(picture, colours, steady)
      }
      aim(path, frames)
      if (before?.part !== part) run(part, [{ opacity: 0 }, { opacity: 0 }])
      travellers.set(name, traveller)
    }
    for (const [name, { picture }] of travellers) {
      if (parts.has(name)) continue
      picture.remove()
      travellers.delete(name)
    }
    const box = boxNow(place)
    aim(growing, surfaceFrames(box))
    if (cutting) aim(cutting, [cut(start), cut(box)])
  }

  let ended = false
  const end = (): void => {
    if (ended) return
    ended = true
    watcher.disconnect()
    sizes.disconnect()
    for (const animation of running) animation.cancel()
    layer.remove()
  }
  // It gives way to a dialog before the dialog is painted, and follows a page or a list that changes.
  const watcher = new MutationObserver((changes) => {
    if (over()) end()
    else if (changes.some(({ target }) => !layer.contains(target))) arrange()
  })
  const sizes = new ResizeObserver(arrange)
  arrange()
  watcher.observe(document.body, { childList: true, characterData: true, subtree: true })
  sizes.observe(root)
  growing.finished.then(end, end)

  return {
    seen: () =>
      ended
        ? undefined
        : {
            places: new Map([...travellers].map(([name, { picture }]) => [name, placeOf(name, picture)])),
            box: boxOf(surface),
            surface: getComputedStyle(surface).opacity,
            rest: getComputedStyle(left ?? root).opacity,
          },
    end,
  }
}
