import type { Locator } from '@playwright/test'

/**
 * The track of a switch: the label around its checkbox. The checkbox carries the role, the name and the state, and is
 * out of sight; the track is what is seen and pressed.
 */
export const trackOf = (control: Locator): Locator => control.locator('xpath=ancestor::label[1]')
