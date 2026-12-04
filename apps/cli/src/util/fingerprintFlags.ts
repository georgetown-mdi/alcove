// A certificate fingerprint is unpadded base64url, so one in 64 starts with
// "-", and yargs reads a "-"-leading token after a string option as more
// flags rather than as its value.

import { FINGERPRINT_REGEX } from "@alcove/core";

/** The flags whose value is a certificate fingerprint. */
export const FINGERPRINT_FLAGS: readonly string[] = ["--partner-fingerprint"];

/**
 * `args` with each fingerprint flag followed by a "-"-leading fingerprint
 * joined into one `--flag=value` token, so yargs takes the fingerprint as the
 * flag's value. Only a token matching {@link FINGERPRINT_REGEX} is joined: no
 * option or short-flag cluster of this CLI has that shape, and a token that
 * does not start with "-" is already read as the value. Tokens after a `--`
 * separator are positionals and are left alone.
 */
export function joinFingerprintFlagValues(args: readonly string[]): string[] {
  const joined: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const token = args[index];
    if (token === "--") {
      joined.push(...args.slice(index));
      break;
    }
    const next = args[index + 1];
    if (
      FINGERPRINT_FLAGS.includes(token) &&
      next !== undefined &&
      next.startsWith("-") &&
      FINGERPRINT_REGEX.test(next)
    ) {
      joined.push(`${token}=${next}`);
      index++;
    } else {
      joined.push(token);
    }
  }
  return joined;
}
