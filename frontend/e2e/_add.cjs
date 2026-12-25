// Add in the bar (STU-990): the one button that opens the form for a new entry. Two are drawn, one in the top bar and
// one in the phone's bar, and one of them shows at a time.
exports.addButton = (page) => page.locator('[data-add-entry]').filter({ visible: true })
