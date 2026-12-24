import type { Locator } from '@playwright/test'

/** What is pressed of a switch: the label around its checkbox, which carries the role, the name and the state, out of sight. */
export const labelOf = (control: Locator): Locator => control.locator('xpath=ancestor::label[1]')

/** What is seen of a switch: the track with its knob, inside the label. */
export const trackOf = (control: Locator): Locator => labelOf(control).locator('> .switch-track')
