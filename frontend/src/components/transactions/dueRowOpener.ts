/** The classes of a Due card row (`<li data-testid="due-row">`) whose `DueRowTitle` has `opener`: it bounds the stretched hit area. */
export const dueRowOpenerClass = (opener: (() => void) | undefined): string => (opener !== undefined ? 'row-opener relative' : '')
