// Shared by the scripts that go through an account's page (STU-995): its menu, its statements and the card that opens it.
const tid = (id) => `[data-testid="${id}"]`

/** Presses `choice` in the menu that `button` opens. */
async function choose(page, button, choice) {
  await button.click()
  await page.getByRole('menuitem', { name: choice, exact: true }).click()
}

/** Presses `choice` in "Account actions" on the account's page. */
const chooseAction = (page, choice) => choose(page, page.locator(tid('account-actions')), choice)

/** Opens an account's page from its card on Accounts, by the account's name. */
async function openFromAccounts(page, name) {
  await page.locator(tid('account-name')).getByText(name, { exact: true }).first().click()
  await page.locator(tid('account-detail-title')).waitFor()
}

/** The line of the statement that closes on `close`. */
const statementLine = (page, close) => page.locator(`${tid('card-statement')}[data-close="${close}"]`)

/** Presses `choice` in the menu of the statement that closes on `close`. */
const chooseOnStatement = (page, close, choice) => choose(page, statementLine(page, close).locator(tid('card-statement-actions')), choice)

/** The choices that menu has. The menu is closed again. */
async function choicesOnStatement(page, close) {
  await statementLine(page, close).locator(tid('card-statement-actions')).click()
  await page.getByRole('menu').waitFor()
  const names = await page.getByRole('menuitem').allTextContents()
  await page.keyboard.press('Escape')
  await page.getByRole('menu').waitFor({ state: 'detached' })
  return names
}

/** The statements of a card's page, once both of its replies are there: its credit figures, or why it has none. */
async function statementsReady(page) {
  await page.locator(`${tid('credit-facts')}, ${tid('account-facts-said')}`).waitFor()
  await page.locator(`${tid('account-statements')}[aria-busy="false"]`).waitFor()
}

module.exports = { choose, chooseAction, openFromAccounts, statementLine, chooseOnStatement, choicesOnStatement, statementsReady }
