// STU-903: temporary tags in Settings. The API is faked in the browser by `support/tagsFake.ts`, a stateful stand-in
// for the tags endpoints that works out `archived` from a test-owned clock, as the server does. There is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Tag } from '@tally-trace/shared'
import { HOUSEHOLD_NOW, household, mockHousehold } from './support/fixtures/household'
import { fakeTags, manilaDay, temporaryTag } from './support/tagsFake'
import type { TagsFake } from './support/tagsFake'

test.use({ locale: 'en-US' })

/** Manila's day on the frozen clock: 2026-03-12. */
const TODAY = manilaDay(HOUSEHOLD_NOW)
const [HOUSEHOLD, TRIP] = household.tags

async function open(page: Page, extra: Tag[] = [], archivedAt: Record<number, string> = {}): Promise<TagsFake> {
  await mockHousehold(page, household)
  const fake = await fakeTags(page, [...household.tags, ...extra], HOUSEHOLD_NOW, archivedAt)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('tag-row').first()).toBeVisible()
  return fake
}

const tagsList = (page: Page): Locator => page.getByTestId('tags-list')
const archivedToggle = (page: Page): Locator => page.getByTestId('tags-archived-toggle')
const archivedList = (page: Page): Locator => page.getByTestId('tags-archived-list')
const rowOf = (scope: Locator, name: string): Locator =>
  scope.getByTestId('tag-row').filter({ has: scope.page().getByText(name, { exact: true }) })
const names = (scope: Locator): Promise<string[]> => scope.getByTestId('tag-row').evaluateAll((rows) => rows.map((r) => (r.querySelector('.font-medium')?.textContent ?? '').trim()))
const dialog = (page: Page): Locator => page.locator('.modal-backdrop')
const kindGroup = (page: Page): Locator => dialog(page).getByRole('group', { name: 'Kind', exact: true })
const archiveGroup = (page: Page): Locator => dialog(page).getByRole('group', { name: 'Archive', exact: true })
const pressed = (scope: Locator, name: string): Locator => scope.getByRole('button', { name, exact: true })
const openAdd = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'Add tag', exact: true }).click()
  await expect(dialog(page).getByRole('heading', { name: 'Add tag' })).toBeVisible()
}
const openEdit = async (page: Page, name: string): Promise<void> => {
  await page.getByRole('button', { name: `Edit tag ${name}`, exact: true }).click()
  await expect(dialog(page).getByRole('heading', { name: 'Edit tag' })).toBeVisible()
}
const bodiesOf = (fake: TagsFake, method: string): string[] => fake.requests.filter((r) => r.startsWith(method))

test.describe('Temporary tags in Settings', () => {
  test('creates a temporary tag that archives itself after an end date', async ({ page }) => {
    const fake = await open(page)
    const household = rowOf(tagsList(page), HOUSEHOLD.name)
    await expect(household.getByTestId('tag-kind')).toHaveText('Long-lived · system')
    await expect(rowOf(tagsList(page), TRIP.name).getByTestId('tag-kind')).toHaveText('Long-lived')
    await expect(rowOf(tagsList(page), TRIP.name).getByTestId('tag-archive'), 'a long-lived tag cannot be archived').toHaveCount(0)

    await openAdd(page)
    await expect(pressed(kindGroup(page), 'Long-lived')).toHaveAttribute('aria-pressed', 'true')
    await expect(archiveGroup(page), 'no Archive group for a long-lived tag').toHaveCount(0)
    await pressed(kindGroup(page), 'Temporary').click()
    await expect(pressed(archiveGroup(page), 'When I archive it')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#tag-ends-on'), 'manual archive has no dates').toHaveCount(0)
    await pressed(archiveGroup(page), 'After an end date').click()
    await expect(page.locator('#tag-ends-on')).toBeVisible()
    await expect(page.getByTestId('tag-archive-preview'), 'no preview until Ends is set').toHaveCount(0)
    await dialog(page).getByLabel('Name').fill('Taiwan Trip')
    await page.locator('#tag-ends-on').fill('2027-02-11')
    await expect(page.getByTestId('tag-archive-preview')).toHaveText('Archives itself Feb 12, 2027')
    await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()
    await expect(dialog(page)).toHaveCount(0)

    const row = rowOf(tagsList(page), 'Taiwan Trip')
    await expect(row.getByTestId('tag-kind')).toHaveText('Temporary')
    await expect(row.getByTestId('tag-dates')).toHaveText('Ends Feb 11, 2027')
    await expect(row.getByTestId('tag-auto-archive')).toHaveText('archives itself Feb 12, 2027')
    await expect(row.getByTestId('tag-archive')).toHaveText('Archive now')
    expect(bodiesOf(fake, 'POST')).toEqual(['POST /tags/'])

    await openAdd(page)
    await pressed(kindGroup(page), 'Temporary').click()
    await pressed(archiveGroup(page), 'After an end date').click()
    await dialog(page).getByLabel('Name').fill('Cebu weekend')
    await page.locator('#tag-starts-on').fill('2027-03-01')
    await page.locator('#tag-ends-on').fill('2027-03-03')
    await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()
    await expect(rowOf(tagsList(page), 'Cebu weekend').getByTestId('tag-dates')).toHaveText('Starts Mar 1, 2027 · Ends Mar 3, 2027')

    await openAdd(page)
    await pressed(kindGroup(page), 'Temporary').click()
    await dialog(page).getByLabel('Name').fill('Someday')
    await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()
    const manual = rowOf(tagsList(page), 'Someday')
    await expect(manual.getByTestId('tag-kind')).toHaveText('Temporary')
    await expect(manual.getByTestId('tag-dates')).toHaveCount(0)
    await expect(manual.getByTestId('tag-auto-archive'), 'a tag with no end date is archived by hand only').toHaveCount(0)
    await expect(manual.getByTestId('tag-archive')).toBeVisible()
  })

  test('edits temporary tag dates and switches to manual archive', async ({ page }) => {
    const dated = temporaryTag(61, 'Taiwan Trip', { starts_on: '2027-02-01', ends_on: '2027-02-11' })
    const fake = await open(page, [dated])
    await openEdit(page, 'Taiwan Trip')
    await expect(pressed(kindGroup(page), 'Temporary')).toHaveAttribute('aria-pressed', 'true')
    await expect(pressed(archiveGroup(page), 'After an end date')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#tag-ends-on')).toHaveValue('2027-02-11')
    await expect(page.locator('#tag-ends-on'), 'Ends is required').toHaveAttribute('required', '')
    await expect(page.locator('#tag-starts-on'), 'Starts is optional').not.toHaveAttribute('required', '')
    await expect(page.getByTestId('tag-archive-preview')).toHaveText('Archives itself Feb 12, 2027')
    await page.locator('#tag-ends-on').fill('2027-02-20')
    await expect(page.getByTestId('tag-archive-preview')).toHaveText('Archives itself Feb 21, 2027')
    await page.locator('#tag-starts-on').fill('')
    await dialog(page).getByRole('button', { name: 'Update', exact: true }).click()
    await expect(dialog(page)).toHaveCount(0)
    const row = rowOf(tagsList(page), 'Taiwan Trip')
    await expect(row.getByTestId('tag-dates'), 'Starts can be left empty').toHaveText('Ends Feb 20, 2027')

    // Put a Starts date back, so the switch to manual archive has two dates to clear.
    await openEdit(page, 'Taiwan Trip')
    await page.locator('#tag-starts-on').fill('2027-02-05')
    await dialog(page).getByRole('button', { name: 'Update', exact: true }).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(row.getByTestId('tag-dates')).toHaveText('Starts Feb 5, 2027 · Ends Feb 20, 2027')
    expect(fake.tags.find((t) => t.id === 61)).toMatchObject({ starts_on: '2027-02-05', ends_on: '2027-02-20' })

    await openEdit(page, 'Taiwan Trip')
    await pressed(archiveGroup(page), 'When I archive it').click()
    await expect(page.locator('#tag-ends-on')).toHaveCount(0)
    await expect(page.locator('#tag-starts-on')).toHaveCount(0)
    await expect(page.getByTestId('tag-archive-preview')).toHaveCount(0)
    await dialog(page).getByRole('button', { name: 'Update', exact: true }).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(row.getByTestId('tag-dates'), 'both dates are cleared').toHaveCount(0)
    await expect(row.getByTestId('tag-auto-archive')).toHaveCount(0)
    await expect(row.getByTestId('tag-archive')).toBeVisible()
    expect(fake.tags.find((t) => t.id === 61)).toMatchObject({ kind: 'temporary', starts_on: null, ends_on: null })

    await page.getByRole('button', { name: 'Recolour tag Household', exact: true }).click()
    await expect(dialog(page).getByRole('heading', { name: 'Recolour tag' })).toBeVisible()
    await expect(kindGroup(page), "Household's form has no Kind control").toHaveCount(0)
    await expect(archiveGroup(page)).toHaveCount(0)
  })

  test('keeps dated tag rows clear of their actions', async ({ page }) => {
    const long = temporaryTag(68, 'Taiwan trip with the whole family and cousins', { starts_on: '2026-03-01', ends_on: '2026-03-20' })
    const gone = temporaryTag(69, 'Cebu trip with the whole family and cousins', { starts_on: '2026-01-01', ends_on: '2026-02-11' })
    await open(page, [long, gone])
    await archivedToggle(page).click()
    for (const [list, name] of [[tagsList(page), long.name], [archivedList(page), gone.name]] as const) {
      const row = rowOf(list, name)
      await expect(row).toBeVisible()
      const box = async (l: Locator) => (await l.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 }
      const meta = await box(row.getByTestId('tag-meta'))
      const actions = await box(row.getByRole('button', { name: `Edit tag ${name}` }).locator('xpath=..'))
      const whole = await box(row)
      const apart = meta.x + meta.width <= actions.x + 0.5 || meta.y + meta.height <= actions.y + 0.5
      expect(apart, `${name}: the dates (${JSON.stringify(meta)}) sit beside or above the actions (${JSON.stringify(actions)})`).toBe(true)
      expect(actions.x + actions.width, `${name}: the actions stay inside the row`).toBeLessThanOrEqual(whole.x + whole.width + 0.5)
      expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${name}: the row does not scroll sideways`).toBe(true)
    }
  })

  test('refetches tags that were in flight when the Manila day changed', async ({ page }) => {
    const before = new Date('2026-03-12T15:59:50Z')
    const after = new Date('2026-03-12T16:00:10Z')
    const dated = temporaryTag(70, 'Taiwan Trip', { ends_on: '2026-03-12' })
    const other = temporaryTag(71, 'Someday', {})
    const fake = await open(page, [dated, other])
    fake.now = before
    await page.clock.setFixedTime(before)
    await expect(rowOf(tagsList(page), 'Taiwan Trip')).toBeVisible()
    // A tags read starts before midnight (the archive below invalidates them) and is answered after it.
    let release: () => void = () => undefined
    fake.hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const reads = (): number => fake.requests.filter((r) => r === 'GET /tags/').length
    const readsBefore = reads()
    await rowOf(tagsList(page), 'Someday').getByTestId('tag-archive').click()
    await expect.poll(reads).toBe(readsBefore + 1)
    fake.now = after
    await page.clock.setFixedTime(after)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    release()
    fake.hold = undefined
    await expect(archivedToggle(page), 'the pre-midnight answer was read again after midnight').toHaveText(/Archived \(2\)/)
    await archivedToggle(page).click()
    expect((await names(archivedList(page))).sort()).toEqual(['Someday', 'Taiwan Trip'])
  })

  test('previews automatic archive only when the edited date will apply', async ({ page }) => {
    const kept = temporaryTag(62, 'Kept trip', { ends_on: '2027-02-11', archive_state: 'kept' })
    const hand = temporaryTag(63, 'Hand trip', { ends_on: '2027-02-11', archive_state: 'archived' })
    await open(page, [kept, hand], { 63: '2026-03-01T02:00:00Z' })
    await openEdit(page, 'Kept trip')
    await expect(page.locator('#tag-ends-on')).toHaveValue('2027-02-11')
    await expect(page.getByTestId('tag-archive-preview'), 'a kept tag with its end date unchanged').toHaveCount(0)
    await page.locator('#tag-ends-on').fill('2027-03-01')
    await expect(page.getByTestId('tag-archive-preview')).toHaveText('Archives itself Mar 2, 2027')
    await page.locator('#tag-ends-on').fill('2027-02-11')
    await expect(page.getByTestId('tag-archive-preview'), 'back to the stored date').toHaveCount(0)
    await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click()

    await archivedToggle(page).click()
    await page.getByRole('button', { name: 'Edit tag Hand trip', exact: true }).click()
    await expect(dialog(page).getByRole('heading', { name: 'Edit tag' })).toBeVisible()
    await expect(page.getByTestId('tag-archive-preview'), 'a hand-archived tag stays archived').toHaveCount(0)
    await page.locator('#tag-ends-on').fill('2027-03-01')
    await expect(page.getByTestId('tag-archive-preview'), 'still none after the same edit').toHaveCount(0)
  })

  test('archives a temporary tag into the Archived list', async ({ page }) => {
    const trip = temporaryTag(64, 'Taiwan Trip', { starts_on: '2027-02-01', ends_on: '2027-02-11' })
    const fake = await open(page, [trip])
    await expect(archivedToggle(page), 'nothing archived yet').toHaveCount(0)
    expect(await names(tagsList(page))).toEqual(['Household', 'Japan trip', 'Taiwan Trip'])
    await rowOf(tagsList(page), 'Taiwan Trip').getByTestId('tag-archive').click()
    await expect(archivedToggle(page)).toHaveText(/Archived \(1\)/)
    await expect(archivedToggle(page), 'collapsed after the move').toHaveAttribute('aria-expanded', 'false')
    await expect(archivedList(page)).toHaveCount(0)
    expect(await names(tagsList(page))).toEqual(['Household', 'Japan trip'])
    expect(bodiesOf(fake, 'POST')).toEqual(['POST /tags/64/archive'])
    await archivedToggle(page).click()
    await expect(archivedToggle(page)).toHaveAttribute('aria-expanded', 'true')
    expect(await names(archivedList(page))).toEqual(['Taiwan Trip'])
    const row = rowOf(archivedList(page), 'Taiwan Trip')
    await expect(row.getByTestId('tag-archived-on')).toHaveText('archived Mar 12, 2026')
    expect(TODAY).toBe('2026-03-12')
    await expect(row.getByTestId('tag-unarchive')).toBeVisible()
    await expect(row.getByTestId('tag-archive')).toHaveCount(0)
    await expect(row.getByTestId('tag-auto-archive')).toHaveCount(0)
    await expect(row.getByRole('button', { name: 'Edit tag Taiwan Trip' }), 'Edit stays on an archived row').toBeVisible()
    await expect(row.getByRole('button', { name: 'Delete tag Taiwan Trip' })).toBeVisible()
  })

  test('unarchives a tag back into the main list', async ({ page }) => {
    const auto = temporaryTag(65, 'Taiwan Trip', { starts_on: '2026-01-01', ends_on: '2026-02-11' })
    const fake = await open(page, [auto])
    await expect(archivedToggle(page)).toHaveText(/Archived \(1\)/)
    expect(await names(tagsList(page))).toEqual(['Household', 'Japan trip'])
    await archivedToggle(page).click()
    const archived = rowOf(archivedList(page), 'Taiwan Trip')
    await expect(archived.getByTestId('tag-archived-on'), 'an automatic archive happened the day after Ends').toHaveText('archived Feb 12, 2026')
    await archived.getByTestId('tag-unarchive').click()
    await expect(archivedToggle(page), 'the disclosure goes with its last tag').toHaveCount(0)
    expect(bodiesOf(fake, 'POST')).toEqual(['POST /tags/65/unarchive'])
    expect(await names(tagsList(page))).toEqual(['Household', 'Japan trip', 'Taiwan Trip'])
    const row = rowOf(tagsList(page), 'Taiwan Trip')
    await expect(row.getByTestId('tag-dates')).toHaveText('Starts Jan 1, 2026 · Ends Feb 11, 2026')
    await expect(row.getByTestId('tag-archive')).toHaveText('Archive now')
    await expect(row.getByTestId('tag-auto-archive'), 'a kept tag does not archive itself again').toHaveCount(0)
    await expect(row.getByTestId('tag-unarchive')).toHaveCount(0)
  })

  test('keeps the tag row in place when Archive or Unarchive fails', async ({ page }) => {
    const live = temporaryTag(66, 'Live trip', { ends_on: '2027-02-11' })
    const done = temporaryTag(67, 'Done trip', { ends_on: '2026-02-11' })
    const fake = await open(page, [live, done])
    const reads = (): number => fake.requests.filter((r) => r === 'GET /tags/').length

    fake.fail.archive = { status: 409, detail: 'Tag is already archived' }
    const before = reads()
    await rowOf(tagsList(page), 'Live trip').getByTestId('tag-archive').click()
    await expect(page.getByRole('alert').filter({ hasText: 'Tag is already archived' })).toBeVisible()
    expect(await names(tagsList(page)), 'the row stays in the same list').toEqual(['Household', 'Japan trip', 'Live trip'])
    await expect(archivedList(page)).toHaveCount(0)
    expect(reads(), 'a refused click refetches nothing').toBe(before)
    fake.fail.archive = undefined
    await rowOf(tagsList(page), 'Live trip').getByTestId('tag-archive').click()
    await expect(page.getByRole('alert').filter({ hasText: 'Tag is already archived' })).toHaveCount(0)
    await expect(archivedToggle(page)).toHaveText(/Archived \(2\)/)
    expect(await names(tagsList(page))).toEqual(['Household', 'Japan trip'])

    await archivedToggle(page).click()
    fake.fail.unarchive = { status: 409, detail: 'Tag is not archived' }
    const beforeUnarchive = reads()
    await rowOf(archivedList(page), 'Done trip').getByTestId('tag-unarchive').click()
    await expect(page.getByRole('alert').filter({ hasText: 'Tag is not archived' })).toBeVisible()
    expect((await names(archivedList(page))).sort(), 'the row stays under Archived').toEqual(['Done trip', 'Live trip'])
    expect(reads()).toBe(beforeUnarchive)
    fake.fail.unarchive = undefined
    await rowOf(archivedList(page), 'Done trip').getByTestId('tag-unarchive').click()
    await expect(archivedToggle(page)).toHaveText(/Archived \(1\)/)
    expect(await names(tagsList(page))).toEqual(['Household', 'Japan trip', 'Done trip'])
  })
})
