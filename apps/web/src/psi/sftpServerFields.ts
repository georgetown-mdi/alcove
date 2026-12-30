/**
 * The fields an SFTP server is described with, in each form that asks for one:
 * their labels, their checks and messages, and how an address pasted into the
 * server field is read. No React (the fields: `components/SftpServerFields`).
 */

import {
  ConnectionConfigSchema,
  HOST_KEY_FINGERPRINT_REGEX,
  withRetainModeImplications,
} from "@alcove/connection-settings/connection";
import {
  isBareSftpHost,
  isSftpPort,
  parseSftpUrl,
} from "@alcove/connection-settings/sftpUrl";

import type { SftpUrlFields } from "@alcove/connection-settings/sftpUrl";

/** The label of the folder this party reads, where the two are separate. */
export const PARTNER_FOLDER_LABEL = "Folder your partner writes to";

/** The label of the folder this party writes, where the two are separate. */
export const OWN_FOLDER_LABEL = "Folder you write to";

/** What a form says when the server field holds more than a bare host. */
export const BARE_HOST_REQUIREMENT =
  "Enter just the server address (like sftp.example.org) - not a full URL " +
  "or login details.";

/** What the server field says when it refused a paste and was cleared. */
export const UNREADABLE_HOST_PASTE =
  "The pasted address could not be read and was cleared. " +
  BARE_HOST_REQUIREMENT;

const SFTP_URL_SCHEME = /^(sftp|ssh):\/\//i;

const AT_SIGN_AFTER_ADDRESS = /^[^/]*\/\/[^/]*\/.*@/s;

/** An IPv4 address: four numbers, each 0 to 255. */
const IPV4_ADDRESS =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/;

/** A dotted name. Each label starts and ends with a letter or digit, and the
 * last is two or more letters. */
const DOTTED_HOST_NAME =
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;

/** A bare `user@host`, its host still to be checked. The username is letters,
 * digits and `.`, `_`, `+` or `-`, so `user:password@host` does not match. */
const USER_AT_HOST =
  /^(?<username>[\p{L}\p{N}._+-]+)@(?<host>[A-Za-z0-9.-]+)$/u;

/** The username and server a bare `user@host` states, or undefined for other
 * text. A password of that same shape ("P@ss.word") cannot be told from a login
 * and is read as one. */
function userAtHostFieldsOf(
  input: string,
): { host: string; username: string } | undefined {
  const login = USER_AT_HOST.exec(input)?.groups;
  if (login === undefined) return undefined;
  const { host, username } = login;
  return IPV4_ADDRESS.test(host) || DOTTED_HOST_NAME.test(host)
    ? { host, username }
    : undefined;
}

const LINE_BREAK_OR_CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** The connection fields a pasted `sftp://` or `ssh://` URL states, or null when
 * the input is not such a URL or its parser refuses it. Also null when it holds
 * a line break or other control character, since URL parsing removes line breaks
 * and tabs and would join a following line to the address, or when an `@`
 * follows the address: a `/` in an unescaped password ends the address there,
 * leaving the rest of the password in the directory. */
function sftpUrlFieldsOf(input: string): SftpUrlFields | null {
  if (!SFTP_URL_SCHEME.test(input.trim())) return null;
  if (LINE_BREAK_OR_CONTROL.test(input.trim())) return null;
  if (AT_SIGN_AFTER_ADDRESS.test(input.trim())) return null;
  try {
    return parseSftpUrl(input);
  } catch {
    return null;
  }
}

/** The fields an address pasted into the server field states, its directory for
 * the form's first folder field. */
export interface PastedSftpAddress {
  host: string;
  port?: string;
  username?: string;
  directory?: string;
}

/**
 * Read text pasted into the server field. A full `sftp://` or `ssh://` address
 * is split into its fields, without any password in it, and a bare `user@host`
 * into the two it states, as is a password shaped like one ("P@ss.word"). A full
 * address that cannot be read, or any other text with login details (`@`) or a
 * further line, is refused, since it may hold a password. Undefined for other
 * text, which the input takes as pasted.
 */
export function readPastedSftpAddress(
  pasted: string,
): PastedSftpAddress | "refused" | undefined {
  const login = userAtHostFieldsOf(pasted.trim());
  if (login !== undefined) return login;
  const parsed = sftpUrlFieldsOf(pasted);
  if (parsed === null)
    return SFTP_URL_SCHEME.test(pasted.trim()) ||
      pasted.includes("@") ||
      LINE_BREAK_OR_CONTROL.test(pasted.trim())
      ? "refused"
      : undefined;
  return {
    host: parsed.host,
    ...(parsed.port !== undefined ? { port: String(parsed.port) } : {}),
    ...(parsed.username !== undefined ? { username: parsed.username } : {}),
    ...(parsed.path !== undefined ? { directory: parsed.path } : {}),
  };
}

/** The server field's error message, or undefined when it holds a bare server
 * address. */
export function sftpServerAddressError(typed: string): string | undefined {
  const host = typed.trim();
  if (host === "") return "Enter the SFTP server address.";
  return isBareSftpHost(host) ? undefined : BARE_HOST_REQUIREMENT;
}

/** The username field's error message where a form requires one, or undefined
 * when one is entered. */
export function sftpUsernameError(typed: string): string | undefined {
  return typed.trim() === ""
    ? "Enter the username for the SFTP account."
    : undefined;
}

/** A port as typed: `Number` alone also reads "1e1" and "0x16". */
const DECIMAL_DIGITS = /^[0-9]+$/;

/** The port field's error message, or undefined when it is a port or blank. */
export function sftpPortError(typed: string): string | undefined {
  const port = typed.trim();
  return port === "" || (DECIMAL_DIGITS.test(port) && isSftpPort(Number(port)))
    ? undefined
    : "Enter a port number between 1 and 65535.";
}

/** A blocking error over a split directory pair, on one of its two fields. */
interface SftpDirectoryError {
  field: "remoteDirectory" | "outboundDirectory";
  message: string;
}

/**
 * What a form says when a split pair names only its outbound half. It
 * lands on the empty INBOUND field, the one the operator has to fill, and offers
 * the other way out of the state -- dropping back to one shared directory.
 */
export const SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT =
  "Enter the folder your partner writes to, or choose Use one folder.";

/** What a form says, on the OUTBOUND field, while separate folders are
 * chosen and it is blank. */
export const SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT =
  "Enter the folder you write to, or choose Use one folder.";

/**
 * What a form says when the two halves name one directory. Worded as
 * different folders rather than as differing text, because the library
 * refuses only the pairs its own textual comparison can see as one directory
 * -- a trailing slash or a "." segment makes two different strings one
 * folder. The library under-collapses by design: a pair that differs only
 * through ".." segments, case, or the login-home expansion of a relative
 * path is the operator's own to keep distinct, per `pathsResolveToSameDir`'s
 * stated design.
 */
export const SPLIT_DIRECTORY_DISTINCT_REQUIREMENT =
  "Choose two different folders.";

/**
 * The forms' wording for the library's split-directory verdicts, keyed by the
 * message the library produces, each with the field the operator fills to
 * resolve it. The library's refines stay the single statement of WHEN a pair is
 * wrong; these say it in the labels the forms show, because the library words
 * its rules over `inbound_path` and `outbound_path` -- configuration keys the
 * forms never show.
 *
 * An unmapped verdict falls through in the library's own words rather than
 * being swallowed; the form-model tests drive every pair shape the forms can
 * compose and hold each one to a mapped message.
 */
const SPLIT_DIRECTORY_FORM_ERRORS = new Map<string, SftpDirectoryError>([
  [
    "inbound_path and outbound_path must be set together; a split " +
      "directory needs both halves",
    {
      field: "remoteDirectory",
      message: SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT,
    },
  ],
  [
    "inbound_path and outbound_path must differ",
    {
      field: "outboundDirectory",
      message: SPLIT_DIRECTORY_DISTINCT_REQUIREMENT,
    },
  ],
]);

/**
 * The library's own verdict on a split directory pair, in the forms' words and
 * on the field that resolves it, or undefined when the pair is coherent. The
 * rules over the pair -- both halves set together, the two resolving to
 * different directories -- are the library's single statement, so this composes
 * the connection the library would parse and asks the library rather than
 * restating any rule of its own.
 *
 * `retain_files` is set on the composed options because separate folders turn
 * retain mode on for the run; leaving it off would fire the schema's retain
 * refine. A blank
 * inbound half is OMITTED rather than sent as an empty string, so an outbound
 * directory named without an inbound one meets the both-halves-together rule
 * instead of a min-length complaint. A blank outbound half is asked for first:
 * the library would read the pair without it as one shared directory. The host
 * is a stand-in, as each form checks its own.
 */
export function splitDirectoryError(
  inbound: string,
  outbound: string,
): SftpDirectoryError | undefined {
  if (outbound === "")
    return {
      field: "outboundDirectory",
      message: SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT,
    };
  const parsed = ConnectionConfigSchema.safeParse({
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      ...(inbound === "" ? {} : { inboundPath: inbound }),
      outboundPath: outbound,
    },
    options: withRetainModeImplications({ retainFiles: true }),
  });
  if (parsed.success) return undefined;
  const libraryMessage = parsed.error.issues[0].message;
  return (
    SPLIT_DIRECTORY_FORM_ERRORS.get(libraryMessage) ?? {
      field: "outboundDirectory",
      message: libraryMessage,
    }
  );
}

// The shape of a signing partner_fingerprint (43 base64url characters, no
// prefix): a UX heuristic used only to name the "you pasted a signing
// fingerprint" confusion. It is NOT the security control -- the authoritative
// host-key format check is HOST_KEY_FINGERPRINT_REGEX (imported from
// @alcove/connection-settings, so it cannot drift).
const SIGNING_FINGERPRINT_SHAPE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

/**
 * The fingerprints the fingerprint field holds, in the order written. Neither a
 * comma nor whitespace is in the base64 alphabet a fingerprint is written in, so
 * either separates two entries without ambiguity.
 */
export function hostKeyFingerprintEntries(value: string): Array<string> {
  return value.split(/[\s,]+/).filter((entry) => entry !== "");
}

/** The fingerprint field's text for the fingerprints a configuration states. */
export function hostKeyFingerprintField(
  stated: string | ReadonlyArray<string> | undefined,
): string {
  if (stated === undefined) return "";
  return typeof stated === "string" ? stated : stated.join(", ");
}

/** The fingerprint field's error message, or undefined when every entry it holds
 * is a valid literal OpenSSH SHA256 host-key fingerprint. */
export function fingerprintErrorFor(value: string): string | undefined {
  const entries = hostKeyFingerprintEntries(value);
  if (entries.length === 0) return "Enter the server fingerprint.";
  for (const [index, entry] of entries.entries()) {
    const error = fingerprintEntryError(entry);
    if (error === undefined) continue;
    return entries.length === 1
      ? error
      : `Fingerprint ${index + 1} (${fingerprintPreview(entry)}): ${error}`;
  }
  return undefined;
}

// Long enough to tell entries apart by their start, short enough that a pasted
// value is not echoed back whole.
const FINGERPRINT_PREVIEW_LENGTH = 16;

/** The start of a fingerprint entry, for naming it in a message. */
function fingerprintPreview(entry: string): string {
  return entry.length <= FINGERPRINT_PREVIEW_LENGTH
    ? entry
    : `${entry.slice(0, FINGERPRINT_PREVIEW_LENGTH)}...`;
}

/** One fingerprint entry's error message, or undefined when it is valid. */
function fingerprintEntryError(fingerprint: string): string | undefined {
  if (HOST_KEY_FINGERPRINT_REGEX.test(fingerprint)) return undefined;
  if (fingerprint.startsWith("@"))
    return "Enter a literal fingerprint, not an @-file reference.";
  if (SIGNING_FINGERPRINT_SHAPE.test(fingerprint))
    return (
      "This looks like a signing fingerprint (43 characters, no prefix), not " +
      "the server fingerprint. A server fingerprint starts with SHA256: - ask " +
      "whoever runs the SFTP server for it."
    );
  return (
    "Enter the server fingerprint in SHA256: form (SHA256: followed by 43 " +
    "characters)."
  );
}
