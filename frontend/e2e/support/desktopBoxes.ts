// STU-1003 AC9: each control of `targets.ts` as `[left, top, width, height]`, measured with a mouse at 1440x900
// on 7108ff0f, the commit this ticket started from (`boxesOf` in `principles.spec.ts`).
// The four on Plans' Recurring tab that the due list moved down or brought there were measured again for STU-993: same sizes.
export const DESKTOP_BOXES: Readonly<Record<string, readonly (readonly number[])[]>> = {
  // Add came to the bar with STU-990.
  'Add in the bar': [[1069, 10, 85, 44]],
  'active or paused: allocation form': [[539, 929, 92, 28]],
  'active or paused: recurring entry form': [[539, 1141, 92, 28]],
  'card: card-due-clear': [[444, 502, 27, 16]],
  'card: card-due-edit': [[266, 502, 170, 16]],
  'card: card-minimum-clear': [[1147, 482, 27, 16]],
  'card: card-minimum-edit': [[967, 482, 172, 16]],
  'card: card-statement-dates-edit': [[1120, 462, 54, 16]],
  'close: account actions': [[627, 25, 20, 24]],
  'close: account form': [[403, 27, 20, 24]],
  'close: allocation actions': [[628, 24, 20, 24]],
  'close: allocation form': [[628, 24, 20, 24]],
  'close: recurring entry form': [[628, 24, 20, 24]],
  'close: share account': [[467, 25, 20, 24]],
  'close: transaction actions': [[628, 24, 20, 24]],
  'close: transaction form': [[532, 24, 20, 24]],
  // Came with Add in the bar (STU-990): the form's own Close, so nothing moves when the form takes its place.
  'close: transaction form on its way': [[532, 24, 20, 24]],
  'close: wishlist item form': [[403, 27, 20, 24]],
  'delete recurring entry: card': [[1097, 602, 138, 20]],
  'delete recurring entry: limited': [[121, 652, 138, 20]],
  'link in a question': [[521, 471, 98, 20]],
  'link in an envelope row': [[42, 254, 102, 19], [42, 311, 70, 19]],
  // On the list since Add brought its form to every page (STU-990).
  'mark as posted: transaction form': [[24, 624.8, 115, 20]],
  // The theme switch joined the avatar menu with the one bar (STU-990): a third item, the same size.
  'menu items': [[0, 89, 206, 36], [0, 125, 206, 36], [0, 161, 206, 36]],
  'move the next date': [[212, 193, 148, 16]],
  'receipt download': [[138, 292, 111, 18]],
  'reload on a slow page': [[258, 348, 38, 16]],
  'resend verification': [[547, 247.6, 160, 20]],
  'show and hide: archived entries': [[104, 621, 83, 20]],
  'show and hide: archived tags': [[129, 1619.8, 83, 20]],
  'show and hide: credit card settings': [[310, 738.6, 96, 16]],
  'show and hide: inactive accounts': [[104, 1622, 139, 20]],
  'show and hide: more payables': [[749, 2301, 158, 16]],
  'show and hide: review notice': [[121, 345, 255, 20]],
  'skip onboarding': [[280, 17, 23, 16]],
  'spending breakdown rows': [[269, 87, 378, 36], [269, 124, 378, 36], [269, 161, 378, 36], [269, 198, 378, 36], [269, 235, 378, 36], [269, 272, 378, 36], [269, 309, 378, 36], [269, 346, 378, 36]],
  'statement summary': [[38, 302, 596, 20]],
  'switch to transfer': [[65, 529.2, 99, 16]],
  // 16px higher since STU-1004: a save's toast says its state on a line of its own.
  'toast dismiss': [[1375, 789, 28, 24]],
}
