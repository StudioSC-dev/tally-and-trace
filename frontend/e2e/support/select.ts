// The app's short lists (STU-999): the only place in the suite that chooses in one, reads its rows or finds its field.
// A field is the app's own (`components/Select.tsx`).
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { endDoublePress } from './press'

/** Every closed field, for a sweep over a page's controls. */
export const FIELD = '[data-select]'

/**
 * What a list has in the text of its page and a browser's own had not: the chosen words, and a name that only a screen
 * reader has. For a check that compares the text with one from before. The rows were in it, and are.
 */
export const NEW_WORDS = '[data-select], [data-select-label="unseen"]'

/** The labels a reader sees: a list's is no `label` element, and the one its hidden field has is seen by no one. */
export const seenLabels = (scope: Locator): Promise<string[]> =>
  scope.locator('label, [data-select-label]:not([data-select-label="unseen"])').evaluateAll((els) =>
    els
      .filter((e) => !e.matches('.switch') && !e.closest('[data-testid="hidden-select-container"]') && e.getBoundingClientRect().width > 0)
      .map((e) => (e as HTMLElement).innerText.trim()),
  )

/**
 * A list's hidden field has a row that stands above the groups after them. Puts it first again, where a browser's own
 * list had it, before the text of a page is compared with one from before. The order a reader sees is in the list.
 */
export const leadRowFirst = (scope: Page | Locator): Promise<void> =>
  scope.locator('[data-testid="hidden-select-container"] option').evaluateAll((els) => {
    for (const el of els) if (el.textContent === 'Uncategorized') el.parentElement!.insertBefore(el, el.parentElement!.children[1])
  })

/** A row by its value, by its words or by its place in the list. */
export type Choice = string | { label: string } | { index: number }

export interface Row {
  value: string
  words: string
  /** The heading it stands under. */
  group: string | null
  checked: boolean
  disabled: boolean
}

/** The fields in part of a page. */
export const fieldsIn = (scope: Page | Locator): Locator => scope.locator(FIELD)

/** The field under a visible label. */
export const fieldAfter = (scope: Page | Locator, label: string): Locator => scope.locator(`:is(label, [data-select-label]):text-is("${label}") + ${FIELD}`)

/** The list a field has open. It is drawn outside the field's window, so the field says which one is its own. */
export async function listOf(field: Locator): Promise<Locator> {
  await expect(field, 'the list is open').toHaveAttribute('aria-expanded', 'true')
  await expect(field).toHaveAttribute('aria-controls', /./)
  const list = field.page().locator(`[id="${await field.getAttribute('aria-controls')}"]`)
  await expect(list).toBeVisible()
  return list
}

/** Opens a list from the keyboard, so nothing is scrolled to reach the field. */
export async function openList(field: Locator): Promise<Locator> {
  await expect(field).toBeEnabled()
  // Again if need be: a window that reads its rows again puts a new field in the old one's place.
  await expect(async () => {
    await field.evaluate((el: HTMLElement) => el.focus({ preventScroll: true }))
    await expect(field, 'the field can be reached').toBeFocused({ timeout: 500 })
  }).toPass({ timeout: 5_000 })
  await field.page().keyboard.press('Enter')
  return listOf(field)
}

export const expectClosed = async (field: Locator): Promise<void> => {
  await expect(field.page().locator('[data-select-list]'), 'the list is gone').toHaveCount(0)
}

export async function closeList(field: Locator): Promise<void> {
  await field.page().keyboard.press('Escape')
  await expectClosed(field)
}

const rowIn = (list: Locator, choice: Choice): Locator => {
  if (typeof choice === 'string') return list.locator(`[role="option"][data-value="${choice}"]`)
  return 'index' in choice ? list.getByRole('option').nth(choice.index) : list.getByRole('option', { name: choice.label, exact: true })
}

/** The row of an open list. */
export const rowOf = async (field: Locator, choice: Choice): Promise<Locator> => rowIn(await listOf(field), choice)

/** Chooses a row, as a person does, without scrolling the page. */
export async function chooseIn(field: Locator, choice: Choice): Promise<void> {
  const list = await openList(field)
  await rowIn(list, choice).click()
  await expect(list, 'the list closes on a choice').toHaveCount(0)
  // A press where the row was is the second of a double one for half a second, and a person's next comes later.
  await endDoublePress(field.page())
}

/** The value a field holds. */
export const valueOf = async (field: Locator): Promise<string> => (await field.getAttribute('data-value')) ?? ''

/** What the library's own hidden select holds for a field. Empty is its "nothing chosen". */
export const hiddenValue = (field: Locator): Promise<string | undefined> =>
  field.evaluate((el) => el.parentElement?.querySelector<HTMLSelectElement>('[data-testid="hidden-select-container"] select')?.value)

/** Puts a value in the hidden select with the events a browser's own filling sends. */
export const fillAsBrowser = (field: Locator, value: string): Promise<void> =>
  field.evaluate((el, value) => {
    const hidden = el.parentElement!.querySelector<HTMLSelectElement>('[data-testid="hidden-select-container"] select')!
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(hidden, value)
    for (const type of ['input', 'change']) hidden.dispatchEvent(new Event(type, { bubbles: true }))
  }, value)

/** Every select in the page, the library's hidden ones left out. */
export const nativeSelects = (page: Page): Promise<string[]> =>
  page.evaluate(() => [...document.querySelectorAll('select')].filter((el) => !el.closest('[data-testid="hidden-select-container"]')).map((el) => el.outerHTML.slice(0, 120)))

/** The words a field shows. */
export const wordsOf = (field: Locator): Promise<string> =>
  field.evaluate((el) => (el.querySelector('[data-select-words]')?.textContent ?? '').replace(/\s+/g, ' ').trim())

export const expectValue = async (field: Locator, value: string, message?: string): Promise<void> => expect(field, message).toHaveAttribute('data-value', value)

export const expectWords = (field: Locator, words: string, message?: string): Promise<void> => expect.poll(() => wordsOf(field), { message }).toBe(words)

/** Every row, top to bottom. The list is opened to read them, and closed again. One that is locked doesn't open. */
export async function rowsOf(field: Locator): Promise<Row[]> {
  // The library's hidden select has the rows too, without their headings.
  if (await field.isDisabled()) {
    return field.evaluate((el) =>
      [...(el.parentElement?.querySelector<HTMLSelectElement>('[data-testid="hidden-select-container"] select')?.options ?? [])]
        // Its first is the library's own, for nothing chosen.
        .slice(1)
        .map((option) => ({
          value: option.value,
          words: (option.textContent ?? '').replace(/\s+/g, ' ').trim(),
          group: null,
          checked: option.selected,
          disabled: option.disabled,
        })),
    )
  }
  const list = await openList(field)
  const rows = await list.getByRole('option').evaluateAll((all) =>
    all.map((row) => {
      const group = row.closest('[role="group"]')?.getAttribute('aria-labelledby')
      return {
        value: row.getAttribute('data-value') ?? '',
        words: (row.textContent ?? '').replace(/\s+/g, ' ').trim(),
        group: group ? (document.getElementById(group)?.textContent ?? '').trim() : null,
        checked: row.getAttribute('aria-selected') === 'true',
        disabled: row.getAttribute('aria-disabled') === 'true',
      }
    }),
  )
  await closeList(field)
  return rows
}

/** The words of every row, top to bottom. */
export const rowWords = async (field: Locator): Promise<string[]> => (await rowsOf(field)).map((row) => row.words)

/** Waits until a list has a row, which may come with an answer of the server. */
export const expectRow = (field: Locator, words: string, message?: string): Promise<void> => expect.poll(() => rowWords(field), { message }).toContain(words)

/** Waits until the rows that can be chosen say these words, and no more. */
export const expectRows = (field: Locator, words: readonly (string | RegExp)[], message?: string): Promise<void> =>
  expect
    .poll(async () => (await rowsOf(field)).filter((row) => !row.disabled).map((row) => row.words), { message })
    .toEqual(words.map((word) => (typeof word === 'string' ? word : expect.stringMatching(word))))
