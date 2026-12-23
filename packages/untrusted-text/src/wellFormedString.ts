/**
 * Index of the first UTF-16 code unit of `value` that is an unpaired
 * surrogate, or -1 when the string is well-formed. A lone surrogate is not a
 * Unicode scalar value and has no UTF-8 encoding, so RFC 8785 section 3.2.2.2
 * requires an implementation to terminate with an error rather than emit bytes
 * for it (see docs/spec/CANONICAL_ENCODING.md).
 *
 * The single reading of "well-formed" for the whole package: the canonical
 * encoder refuses such a string (@alcove/document-schema/canonical) and the linkage-terms
 * schema refuses a document holding one (@alcove/linkage-terms/linkageTermsSchema), so
 * the boundary that rejects and the encoder that would have thrown cannot
 * disagree about which strings are encodable.
 *
 * A code-unit scan rather than `String.prototype.isWellFormed`, which is
 * ES2024 while this package compiles against the ES2022 lib; the canonical
 * encoder installs it from this scan where the engine lacks it.
 */
export function loneSurrogateIndex(value: string): number {
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit < 0xd800 || unit > 0xdfff) continue;
    if (unit >= 0xdc00) return index;
    // charCodeAt past the end is NaN, which fails this range test, so a high
    // surrogate in the final position is reported as unpaired.
    const next = value.charCodeAt(index + 1);
    if (!(next >= 0xdc00 && next <= 0xdfff)) return index;
    index++;
  }
  return -1;
}

/**
 * `value` with each unpaired surrogate replaced by U+FFFD, the replacement
 * `String.prototype.toWellFormed` makes (ES2024; this package compiles
 * against the ES2022 lib). A well-formed string is returned unchanged.
 */
export function replaceLoneSurrogates(value: string): string {
  let index = loneSurrogateIndex(value);
  if (index === -1) return value;
  let result = value.slice(0, index);
  while (index < value.length) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        result += value.slice(index, index + 2);
        index += 2;
        continue;
      }
      result += "\ufffd";
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      result += "\ufffd";
    } else {
      result += value[index];
    }
    index++;
  }
  return result;
}
