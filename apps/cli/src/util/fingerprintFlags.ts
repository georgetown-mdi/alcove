// A certificate fingerprint is unpadded base64url, so one in 64 starts with
// "-", and yargs reads a "-"-leading token after a string option as more
// flags rather than as its value.

import { FINGERPRINT_REGEX } from "@alcove/core/config/signing";

/** The flags whose value is a certificate fingerprint. */
export const FINGERPRINT_FLAGS: readonly string[] = ["--partner-fingerprint"];

function isDashLeadingFlagValue(token: string): boolean {
  if (!token.startsWith("-")) return false;
  if (FINGERPRINT_REGEX.test(token)) return true;
  return !token.startsWith("--") && token.length > 2;
}

/**
 * `args` with each fingerprint flag followed by a "-"-leading fingerprint
 * joined into one `--flag=value` token, so yargs takes the fingerprint as the
 * flag's value, and the handler then refuses a value that is not a fingerprint.
 * A "-"-leading token is joined when it matches {@link FINGERPRINT_REGEX} or
 * is longer than a single short flag and not a "--" option, so a mistyped
 * fingerprint is not parsed as `-h` or `-V`. Tokens after a `--` separator are
 * positionals and are left alone.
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
      isDashLeadingFlagValue(next)
    ) {
      joined.push(`${token}=${next}`);
      index++;
    } else {
      joined.push(token);
    }
  }
  return joined;
}
