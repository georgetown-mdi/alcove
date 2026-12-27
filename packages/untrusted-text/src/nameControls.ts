/**
 * The characters no name may contain: the C0 controls, DEL, the C1 controls, and
 * {@link BIDI_CONTROL_PATTERN}. Header sanitation (`file.ts`) removes exactly this
 * class and `NAME_SHAPE_PATTERN` refuses it, held equal by
 * packages/linkage-terms/test/nameShapeParity.test.ts (docs/spec/PARSED_INPUT_BOUNDS.md,
 * CSV header sanitation at ingestion). Written as escapes, never raw bytes.
 */
export const NAME_CONTROL_CHAR_PATTERN =
  /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;

/**
 * The nine Unicode bidirectional formatting characters that open a layout scope
 * outliving themselves (UAX #9 embeddings, overrides and isolates), the half of
 * {@link NAME_CONTROL_CHAR_PATTERN} `replaceControlCharactersForDisplay` does not
 * reach. The implicit marks LRM, RLM and ALM open no scope and stay outside.
 */
export const BIDI_CONTROL_PATTERN = /[\u202a-\u202e\u2066-\u2069]/u;

/**
 * The zero-width space, non-joiner and joiner, the word joiner, and the
 * zero-width no-break space. Outside {@link NAME_CONTROL_CHAR_PATTERN}: a name
 * in some scripts is spelled with a joiner or a non-joiner.
 */
const ZERO_WIDTH_CHAR_PATTERN = /[\u200b-\u200d\u2060\ufeff]/u;

/**
 * Whether `value` holds a {@link NAME_CONTROL_CHAR_PATTERN} character or a
 * zero-width one: what neither an SFTP server's address nor any text of an
 * invitation's connection endpoint may hold.
 */
export function holdsControlOrZeroWidthChar(value: string): boolean {
  return (
    NAME_CONTROL_CHAR_PATTERN.test(value) || ZERO_WIDTH_CHAR_PATTERN.test(value)
  );
}

/**
 * `value` with every {@link NAME_CONTROL_CHAR_PATTERN} character removed, and
 * `value` itself (by reference) when it holds none, so a caller can compare
 * identity to learn whether anything was removed. Split-and-join, so no second
 * `/g` literal has to match the pattern.
 */
export function stripNameControlChars(value: string): string {
  if (!NAME_CONTROL_CHAR_PATTERN.test(value)) return value;
  return value.split(NAME_CONTROL_CHAR_PATTERN).join("");
}
