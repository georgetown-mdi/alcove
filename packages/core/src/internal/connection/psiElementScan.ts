// The element count of a partner-supplied PSI set, read from its length: a
// set is its elements packed with no framing (docs/spec/PROTOCOL.md, PSI set
// framing), so its count is fixed by its byte length before any byte reaches
// the engine, and a length that is not a whole number of elements is refused.

import { PSI_MASKING_SUITE } from "./psiMaskingSuite.ts";

/**
 * Bytes of one encrypted PSI element, the masking suite's element: every
 * element a conforming request, response or setup holds has this length, on
 * both backends.
 */
export const PSI_ELEMENT_BYTES = PSI_MASKING_SUITE.elementBytes;

/**
 * The three partner-supplied PSI message kinds decoded at the participant
 * call sites.
 * @internal
 */
export type PsiMessageKind = "request" | "response" | "serverSetup";

/**
 * The number of elements a PSI set of `byteLength` bytes holds. Throws when
 * the length is not a whole number of {@link PSI_ELEMENT_BYTES}-byte
 * elements.
 * @internal
 */
export function psiSetElementCount(byteLength: number): number {
  if (byteLength % PSI_ELEMENT_BYTES !== 0)
    throw new Error(
      `a PSI set of ${String(byteLength)} bytes is not a whole number of ${String(PSI_ELEMENT_BYTES)}-byte elements`,
    );
  return byteLength / PSI_ELEMENT_BYTES;
}
