// STU-1003 AC9: each control of `targets.ts` as `[left, top, width, height]`, measured with a mouse at 1440x900
// on 7108ff0f, the commit this ticket started from (`boxesOf` in `principles.spec.ts`).
// The four on Plans' Recurring tab that the due list moved down or brought there were measured again for STU-993: same sizes.
// All recurring entries (STU-993) made buttons of two that were words, and the last five of the list are its own and the wishlist's.
// Inactive accounts stands 72px higher, where the tag dropdown's line was (STU-1019): same size.
// Four below the due list stand 12px higher: an overdue row no longer has a second line saying so (STU-1032). Same sizes.
// STU-1033: the seven Close of the older windows are the X now, and the two active or paused boxes stand higher over underlined fields.
export const DESKTOP_BOXES: Readonly<Record<string, readonly (readonly number[])[]>> = {
  // Add came to the bar with STU-990.
  'Add in the bar': [[1069, 10, 85, 44]],
  'active or paused: allocation form': [[539, 920, 92, 28]],
  'active or paused: recurring entry form': [[539, 1133, 92, 28]],
  // An account's page came with STU-995.
  'card: account menu items': [[0, 0, 206, 36], [0, 36, 206, 36], [0, 72, 206, 36], [0, 108, 206, 36]],
  'card: account-actions': [[1292, 136, 44, 44]],
  'card: card-statement-actions': [[1267, 524, 44, 44]],
  'card: statement menu items': [[0, 0, 206, 36], [0, 36, 206, 36], [0, 72, 206, 36], [0, 108, 206, 36], [0, 144, 206, 36]],
  'card: statement summary': [[129, 522, 1134, 45]],
  'close: account form': [[387, 17, 44, 44]],
  'close: allocation actions': [[612, 16, 44, 44]],
  'close: allocation form': [[612, 16, 44, 44]],
  'close: recurring entry form': [[612, 16, 44, 44]],
  'close: share account': [[451, 17, 44, 44]],
  // The details of an entry (STU-996): Close is beside the entry's name, and the receipt is under all its pairs.
  'close: transaction actions': [[451, 13, 44, 44]],
  // The entry form's panel (STU-996): Close is as large as its place, and Posted is a row under More options.
  'close: transaction form': [[428, 8, 44, 44]],
  // Came with Add in the bar (STU-990): the form's own Close, so nothing moves when the form takes its place.
  'close: transaction form on its way': [[428, 8, 44, 44]],
  'close: wishlist item form': [[387, 17, 44, 44]],
  'delete recurring entry: card': [[248, 707, 164, 30]],
  'delete recurring entry: limited': [[161, 707, 164, 30]],
  'link in a question': [[521, 471, 98, 20]],
  'link in an envelope row': [[42, 254, 102, 19], [42, 311, 70, 19]],
  // On the list since Add brought its form to every page (STU-990).
  'loan: controls of its payments': [[1172, 416, 139, 38], [1199, 520, 112, 38], [1199, 576, 112, 38], [1199, 632, 112, 38], [1187, 704, 124, 38]],
  'mark as posted: transaction form': [[21, 756, 439, 36]],
  // The theme switch joined the avatar menu with the one bar (STU-990): a third item, the same size.
  'menu items': [[0, 89, 206, 36], [0, 125, 206, 36], [0, 161, 206, 36]],
  'move the next date': [[212, 193, 148, 16]],
  'receipt download': [[139, 448, 111, 18]],
  'reload on a slow page': [[258, 348, 38, 16]],
  'resend verification': [[547, 247.6, 160, 20]],
  'show and hide: archived entries': [[105, 692, 115, 36]],
  'show and hide: archived tags': [[129, 1619.8, 83, 20]],
  'show and hide: credit card settings': [[310, 738.6, 96, 16]],
  // 160px up since the cards are shorter (STU-995).
  // Accounts are rows since STU-995, so the list is shorter and this sits higher.
  'show and hide: inactive accounts': [[104, 1003, 139, 20]],
  // STU-997: the button under Home's due rows, as high as a finger needs on every screen.
  'show and hide: more of what is due': [[620.5, 864, 199, 44]],
  'show and hide: review notice': [[121, 361, 255, 20]],
  // STU-997: the tour's Skip is the shared button, which can say that it saves. The word is where it was.
  'skip onboarding': [[266, 9, 49, 32]],
  // Each row is 48px, with a rule between them (STU-996).
  'spending breakdown rows': [[269, 107, 378, 48], [269, 156, 378, 48], [269, 205, 378, 48], [269, 254, 378, 48], [269, 303, 378, 48], [269, 352, 378, 48], [269, 401, 378, 48], [269, 450, 378, 48]],
  'switch to transfer': [[62, 181, 99, 16]],
  // 16px higher since STU-1004: a save's toast says its state on a line of its own.
  'toast dismiss': [[1375, 789, 28, 24]],
  'mark purchased: wishlist': [[1183, 455, 136, 30], [1183, 512, 136, 30]],
  "link: a wishlist item's own": [[25, 296, 50, 20]],
  'what a wishlist item offers': [[25, 334, 138, 38], [171, 334, 59, 38], [238, 334, 155, 38], [25, 380, 123, 38], [156, 380, 76, 38]],
  'posted: recurring entry': [[122, 367, 78, 38]],
  'auto-post: recurring entry': [[25, 516, 148, 38]],
}
