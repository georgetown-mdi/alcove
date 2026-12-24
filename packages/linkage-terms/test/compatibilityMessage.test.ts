import { describe, expect, test } from "vitest";

import {
  BARE_TERMS_VALUE_PATTERN,
  TERMS_VALUE_DELIMITER,
  bareTermsValue,
  compatibilityMessage,
  quoteTermsValue,
} from "../src/compatibilityMessage.ts";

import {
  controlCharacterMarker,
  replaceControlCharactersForDisplay,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";

// --- The delimiting constructors ---------------------------------------------

describe("quoteTermsValue", () => {
  test("wraps the value and doubles every delimiter inside it", () => {
    expect(quoteTermsValue("MOU-001")).toBe('"MOU-001"');
    expect(quoteTermsValue('a"b')).toBe('"a""b"');
    expect(quoteTermsValue('"')).toBe('""""');
  });

  test("adds only printable ASCII, so the display escape rewrites none of it", () => {
    // The delimiting composes with the single-altitude escape rather than
    // duplicating it: what this adds is passed through untouched, so a run's
    // boundaries reach the operator exactly as composed.
    for (const value of ["MOU-001", 'a"b', "a, b", "[a]"]) {
      const quoted = quoteTermsValue(value);
      expect(sanitizeForDisplay(quoted)).toBe(quoted);
    }
  });

  test("no value renders as a control character the composition placed", () => {
    // The delimiting above bounds what a value can do in PRINTABLE bytes; this
    // is the same bound one level up, where a composition's own structure is a
    // control character -- a block separates its lines with `\n`, escaped
    // whole where shown. The escape treats that line break and a value's own
    // alike, so the delimiting boundary must cover every control character,
    // not just the line break, since it cannot know which ones a composition
    // uses to build structure.
    for (let codePoint = 0; codePoint <= 0x9f; codePoint += 1) {
      const character = String.fromCodePoint(codePoint);
      if (!/\p{Cc}/u.test(character)) continue;
      const quoted = quoteTermsValue(`a${character}b`);
      const where = `U+${codePoint.toString(16).padStart(4, "0")}`;
      expect(quoted, where).toBe(`"a${controlCharacterMarker(codePoint)}b"`);
      // What the operator meets: the escape has nothing left to act on, and the
      // token it writes for a composition's own control character is nowhere in
      // the run.
      expect(sanitizeForDisplay(quoted), where).toBe(quoted);
      expect(sanitizeForDisplay(quoted), where).not.toContain(
        sanitizeForDisplay(character),
      );
    }
  });

  test("the treatment is idempotent and adds no run boundary of its own", () => {
    // It runs at a composition site, and a value may pass more than one before
    // it is shown (a fragment redacted and delimited by a producer, then
    // included in a wider clause), so a second pass must be a no-op rather
    // than a second marker over the first.
    const value = "a\nb\tc\x7fd";
    const once = replaceControlCharactersForDisplay(value);
    expect(replaceControlCharactersForDisplay(once)).toBe(once);
    expect(once).not.toContain(TERMS_VALUE_DELIMITER);
    expect(once).not.toContain("\\");
    expect(quoteTermsValue(value)).toBe(`"${once}"`);
  });
});

describe("bareTermsValue", () => {
  test("renders a schema-shaped value undelimited", () => {
    for (const value of ["1.0.0", "2.0.0", "2030-01-01", "9"])
      expect(bareTermsValue(value)).toBe(value);
  });

  test("the bare shape contains nothing a clause boundary is made of", () => {
    // Half of what licenses rendering a value bare at all: the payload list is
    // built from `,`, `[`, and `]`, and a run is closed by the delimiter, so a
    // shape admitting none of those cannot reach for the structure around it.
    // Each case has a digit so it is the character under test that fails it
    // rather than the digit requirement below.
    //
    // The last three are the non-ASCII characters a charset relaxation
    // would most plausibly admit: a class widened for a non-ASCII set
    // name -- anything but the clause characters and ASCII whitespace --
    // takes all three, and one widened only to exclude JavaScript's `\s`
    // still takes the zero-width space, which that class does not count
    // as whitespace. Each breaks the assumption the bare form rests on,
    // that a value the shape admits is exactly one token, in a way none of
    // the ASCII cases above does: the first two separate a token or break
    // a line while the ASCII whitespace class names neither, and the third
    // is invisible, so the token a reader sees is not the
    // one the vocabulary check measured. Named rather than listed bare so a
    // failure says which character got through.
    for (const [name, forbidden] of [
      ["the delimiter", TERMS_VALUE_DELIMITER],
      ["a space", " "],
      ["a comma", ","],
      ["an opening bracket", "["],
      ["a closing bracket", "]"],
      ["a newline", "\n"],
      ["a no-break space", "\u00a0"],
      ["a line separator", "\u2028"],
      ["a zero-width space", "\u200b"],
    ])
      expect(BARE_TERMS_VALUE_PATTERN.test(`a1${forbidden}b`), name).toBe(
        false,
      );
  });

  test("a value with no digit is not bare-shaped", () => {
    // The other half. Excluding the space makes a bare value exactly one
    // whitespace-delimited token, which on its own does NOT keep it out of a
    // connective position: the TEMPLATE supplies the spaces around a bare slot,
    // so a letters-only value would stand in the clause as undelimited as the
    // connective beside it. The digit is what separates the two vocabularies --
    // every value these diagnostics render bare has one, and no token of
    // first-party copy does, which the templates themselves are held to below.
    for (const value of [
      "over",
      "names",
      "local",
      "is",
      "match",
      "payload.receive",
      "psi-c",
    ])
      expect(BARE_TERMS_VALUE_PATTERN.test(value)).toBe(false);
  });
});

test("a raw terms value cannot be composed into a diagnostic", () => {
  // The compile-time half of the sweep: the tagged template takes only
  // fragments the delimiting boundary produced, so dropping a delimiter
  // is a build failure rather than a review catch. Both accumulators in
  // validateCompatibility hold the same brand, which is what extends this
  // from one call to every message in the function.
  const partnerChosen: string = 'MOU-001", partner is "MOU-666';
  // @ts-expect-error a plain string is not a CompatibilityMessageFragment
  const composed = compatibilityMessage`local is ${partnerChosen}`;
  // The runtime is unaffected -- the guarantee is the type error above, and this
  // keeps the binding used so the assertion is not silently dropped.
  expect(composed).toContain("local is ");
});
