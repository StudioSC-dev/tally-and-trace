import type { Locator, Page } from '@playwright/test'
import { FIELD } from './select'

/** The three states every page designs for itself (docs/design-system.md rule 13). */
export const STATES = ['empty', 'loading', 'error'] as const
export type PageState = (typeof STATES)[number]

/** One page and what the shared page test needs to know about it. */
export interface PageCase {
  name: string
  /** Shows the page in a state: sets up the replies that produce it, then opens the page. */
  open: (page: Page, state: PageState) => Promise<void>
  /** What a person sees that proves each state: every one of them must show. */
  proof: Record<PageState, (page: Page) => Record<string, Locator>>
  /** The figure that answers the page's question, and its other figures; `null` when the page has none (rule 12). */
  figures: ((page: Page) => { leading: Locator; others: Locator }) | null
}

/** The smallest tap target on a coarse pointer (docs/design-system.md rule 9). */
const MIN_TARGET = 44

/** What rule 9 covers. A link used as an action carries `.tap-target`; a ListSheet row keeps its pitch. */
const TOUCHED = `button, ${FIELD}, textarea, input:not([type="hidden"]), [role="tab"], [role="switch"], [role="menuitem"], .button, .seg, .tap-target`

/**
 * The controls under 44px either way. A checkbox, a radio button or a switch is its label, which is what is tapped, and a
 * row's title (`.row-open`) is its row, which its hit area covers. Only
 * a control hidden on purpose (`.sr-only`, inside a visually hidden wrapper such as the sheet's own Dismiss for a
 * screen reader, or not visible at all) is left out: a tiny one still counts.
 */
export const smallTargets = (page: Page): Promise<string[]> =>
  page.evaluate(
    ({ touched, min }) =>
      [...new Set(Array.from(document.querySelectorAll(touched)).map((e) => (e.matches('input[type="checkbox"], input[type="radio"]') ? (e.closest('label') ?? e) : ((e.matches('.row-open') && (e as HTMLElement).offsetParent) || e))))].flatMap((e) => {
        const box = e.getBoundingClientRect()
        if (e.closest('[data-testid="row"], .sr-only') || !e.checkVisibility({ checkVisibilityCSS: true })) return []
        for (let wrap = e.parentElement; wrap; wrap = wrap.parentElement) if (getComputedStyle(wrap).clipPath === 'inset(50%)') return []
        const name = (e.getAttribute('aria-label') ?? e.textContent ?? '').trim() || e.getAttribute('id') || e.tagName.toLowerCase()
        // Half a pixel, for a layout that rounds.
        return box.width < min - 0.5 || box.height < min - 0.5 ? [`tap target "${name}" is ${Math.round(box.width)} by ${Math.round(box.height)}`] : []
      }),
    { touched: TOUCHED, min: MIN_TARGET },
  )

interface Options {
  /** Whether the page is on a touch screen, where the 44px floor applies. */
  touch: boolean
  /** How long to wait for the state to show. */
  timeout?: number
}

/**
 * Opens the page in one state and returns what is wrong with it: a proof that does not show, a page wider than the
 * screen, a tap target that is too small, or a leading figure that does not lead. An empty list is a good page.
 */
export async function problemsOf(page: Page, c: PageCase, state: PageState, { touch, timeout = 15_000 }: Options): Promise<string[]> {
  const problems: string[] = []
  await c.open(page, state)
  for (const [what, proof] of Object.entries(c.proof[state](page))) {
    const shows = await proof.waitFor({ state: 'visible', timeout }).then(() => true, () => false)
    if (!shows) problems.push(`${state}: ${what} does not show`)
  }
  await page.evaluate(() => document.fonts.ready)

  const over = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth)
  if (over > 0) problems.push(`the page is ${over}px wider than the screen`)

  if (touch) problems.push(...(await smallTargets(page)))

  if (c.figures) {
    const { leading, others } = c.figures(page)
    // Only the figures a person sees are counted, ordered and sized.
    const { found, leads, larger } = await page.evaluate(
      ({ leading, others }) => {
        const seen = (els: Node[]) => (els as Element[]).filter((e) => e.checkVisibility({ checkVisibilityCSS: true }))
        const size = (e: Element): number => parseFloat(getComputedStyle(e).fontSize)
        const [lead, ...extra] = seen(leading)
        if (!lead || extra.length > 0) return { found: lead ? extra.length + 1 : 0, leads: false, larger: false }
        const rest = seen(others)
        const top = lead.getBoundingClientRect().top
        return {
          found: 1,
          leads: rest.every((o) => (lead.compareDocumentPosition(o) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 && o.getBoundingClientRect().top >= top),
          larger: rest.every((o) => size(o) < size(lead)),
        }
      },
      { leading: await leading.elementHandles(), others: await others.elementHandles() },
    )
    if (found !== 1) problems.push(`the page has ${found} leading figures`)
    else {
      if (!leads) problems.push('the leading figure is not first')
      if (!larger) problems.push('the leading figure is not the largest')
    }
  }
  return problems
}
