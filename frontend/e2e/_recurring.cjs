// All recurring entries on Plans (STU-993), for the scripts run by hand: one list of rows, whose forms are opened from
// the details a row opens.

const listed = (page) => page.locator('[data-testid^="kind-section-"]').first()
const entryRows = (page) => page.locator('[data-testid^="kind-section-"] [data-testid="due-row"]')
/** One entry's row, by its name. */
const entryRow = (page, name) => entryRows(page).filter({ has: page.getByText(name, { exact: true }) })

/** Opens an entry's form from its row's details. */
async function editEntry(page, name) {
  await entryRow(page, name).first().locator('[data-row-title]').click()
  await page.getByTestId('due-details').getByRole('button', { name: 'Edit recurring entry', exact: true }).click()
}

module.exports = { listed, entryRows, entryRow, editEntry }
