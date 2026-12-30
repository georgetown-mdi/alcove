/**
 * A one-line PEM private key for a test to write as a document's mapping key,
 * and the check that none of its body reached a message. Not a real key.
 */

/** The body holds `_`, `-`, and both cases, which a key case rewrite changes. */
const BODY = "zq7x_Wv9k-Jm3t_Pq8r_yd5h_Kk2z";

/** The mapping key: the armor lines and the body on one line. */
export const PEM_MAPPING_KEY = `-----BEGIN PRIVATE KEY----- ${BODY} -----END PRIVATE KEY-----`;

/** How many characters of the body count as a part of it. */
const PART_LENGTH = 6;

const folded = (text: string): string =>
  text.replace(/[_\s]/g, "").toLowerCase();

/** The parts of the body `text` holds, ignoring `_`, spaces, and case. */
export function pemBodyPartsIn(text: string): Array<string> {
  const body = folded(BODY);
  const searched = folded(text);
  return Array.from({ length: body.length - PART_LENGTH + 1 }, (_, at) =>
    body.slice(at, at + PART_LENGTH),
  ).filter((part) => searched.includes(part));
}
