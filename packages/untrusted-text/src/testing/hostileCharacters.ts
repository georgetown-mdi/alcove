// Characters a display boundary has to escape, and the set it leaves alone.

/**
 * @internal
 *
 * Inviter-crafted characters neither a terminal nor JSX escaping neutralizes,
 * built from their code points so this source holds no raw control or bidi
 * byte: an ESC that drives ANSI, a right-to-left override, and a BEL.
 */
export const ESC = String.fromCodePoint(0x1b);
export const RLO = String.fromCodePoint(0x202e);
export const BEL = String.fromCodePoint(0x07);

/**
 * @internal
 *
 * Printable ASCII (U+0020-U+007E), the character set `sanitizeForDisplay` leaves
 * intact and escapes everything else into. Shared by the unit walk over the
 * summary and the render-boundary walk over the mounted DOM so the two halves
 * cannot drift apart on what "escaped" means.
 */
export const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
