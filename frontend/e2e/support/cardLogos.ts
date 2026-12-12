// STU-813: the card network logos are the only full-colour, non-Phosphor marks in the app (docs/design-system.md,
// Icons). The design guards exempt exactly these two things, and nothing else of the logo module.

/** The one source file that holds the logos' artwork: its svg literal and its raw colours. */
export const CARD_LOGO_SOURCE = 'src/components/cardNetwork/CardNetworkMark.tsx'

/** A rendered logo's root `<svg>`. */
export const CARD_LOGO_ROOT = 'svg[data-card-network]'
