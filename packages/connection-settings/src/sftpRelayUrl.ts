/**
 * The address of an SFTP relay (docs/spec/SFTP_RELAY.md): the `wss://` url a
 * browser party dials to reach its partner's SFTP server. An invitation's
 * sftp endpoint may name one, held to {@link sftpRelayUrlRefusal}; one a
 * person enters is read by {@link readEnteredSftpRelayUrl}
 * (docs/spec/INVITATION_TOKEN.md#the-sftp-relay-url).
 */

import { z } from "zod";

import { UsageError } from "@alcove/errors/errors";

/** Upper bound on an SFTP relay url, in UTF-16 code units. */
export const MAX_SFTP_RELAY_URL_LENGTH = 1024;

/**
 * Characters an SFTP relay url may not hold anywhere: `@`, which turns what
 * precedes it into userinfo and moves the host; `\`, which the URL parser
 * reads as `/` in a `wss:` url, ending the host; `?` and `#`, which end the
 * path; `%`, which a dial decodes; whitespace and control characters, which
 * the parser deletes or rewrites. The signaling host's rule
 * (docs/spec/WEBRTC_TRANSPORT.md#broker-socket) applied to the whole url.
 */
const SFTP_RELAY_URL_REFUSED_CHARACTERS = /[@\\?#%]|\s|\p{Cc}/u;

/** Why {@link sftpRelayUrlRefusal} refused a url. */
export type SftpRelayUrlProblem =
  "tooLong" | "delimiter" | "notUrl" | "notWss" | "portZero" | "notCanonical";

/** The refusal of an SFTP relay url, naming the rule it broke in `problem`. */
export class SftpRelayUrlError extends UsageError {
  readonly problem: SftpRelayUrlProblem;
  constructor(problem: SftpRelayUrlProblem, message: string) {
    super(message);
    this.name = "SftpRelayUrlError";
    this.problem = problem;
  }
}

/** The one SFTP relay url the messages and the fields give as an example. */
export const SFTP_RELAY_URL_EXAMPLE = "wss://relay.example.org/sftp";

/**
 * Why `url` cannot name an SFTP relay, or `undefined` when it can: a `wss:`
 * url of at most {@link MAX_SFTP_RELAY_URL_LENGTH} code units, holding none of
 * the refused characters, with a port other than 0, written as the URL
 * parser's `href` gives it back (an empty path may omit its slash). The
 * message starts with `name`, the field as its reader knows it, says what is
 * wrong, and never repeats the url, which can hold a user name or password.
 */
export function sftpRelayUrlRefusal(
  url: string,
  name: string,
): SftpRelayUrlError | undefined {
  const problem = sftpRelayUrlProblem(url);
  if (problem === undefined) return undefined;
  return new SftpRelayUrlError(
    problem,
    WSS_START.test(url)
      ? `${name} ${refusalReason(url, problem)}; write it like ${SFTP_RELAY_URL_EXAMPLE}`
      : `${name} must start with wss://, for example ${SFTP_RELAY_URL_EXAMPLE}`,
  );
}

/** What {@link readEnteredSftpRelayUrl} made of an address. */
export type EnteredSftpRelayUrl =
  | { url: string; refusal?: undefined }
  | { url?: undefined; refusal: SftpRelayUrlError };

/**
 * The SFTP relay url `text`, an address a person entered, names, in the form
 * {@link sftpRelayUrlRefusal} accepts: capital letters in the scheme and host
 * are made lowercase and `:443` is left out. `text` meets every other rule as
 * entered. Never for a partner's address, which is held to the accepted form.
 */
export function readEnteredSftpRelayUrl(
  text: string,
  name: string,
): EnteredSftpRelayUrl {
  const refusal = sftpRelayUrlRefusal(text, name);
  if (refusal === undefined) return { url: text };
  const url =
    refusal.problem === "notCanonical" ? withPlainOrigin(text) : undefined;
  return url === undefined ? { refusal } : { url };
}

/** The start of a `wss:` url, in capital letters or not. */
const WSS_START = /^wss:\/\//i;

/**
 * `url` with the scheme and host in lowercase and without `:443`, where that
 * alone makes it a url {@link sftpRelayUrlRefusal} accepts. Only ASCII letters
 * change: a letter such as U+212A has an ASCII lowercase form, which would
 * name another host than the one shown.
 */
function withPlainOrigin(url: string): string | undefined {
  const plain = url.replace(/^wss:\/\/[^/]*/i, (origin) =>
    origin
      .replace(/[A-Z]/g, (letter) => letter.toLowerCase())
      .replace(/:443$/, ""),
  );
  return sftpRelayUrlProblem(plain) === undefined ? plain : undefined;
}

/** What is wrong with `url`, which starts with `wss://`, as the words that
 * follow the field's name. */
function refusalReason(url: string, problem: SftpRelayUrlProblem): string {
  switch (problem) {
    case "tooLong":
      return `is longer than ${MAX_SFTP_RELAY_URL_LENGTH} characters`;
    case "delimiter":
      return refusedCharacterReason(url);
    case "portZero":
      return "cannot have port 0";
    case "notCanonical":
      return notCanonicalReason(url);
    case "notUrl":
    case "notWss":
      return "is not a valid url";
  }
}

function refusedCharacterReason(url: string): string {
  // First: with an @, any other refused character can be a password's.
  if (url.includes("@"))
    return "cannot have a user name, a password, or @ in it";
  const character = SFTP_RELAY_URL_REFUSED_CHARACTERS.exec(url)?.[0] ?? "";
  // In words: a terminal shows an escaped one doubled.
  if (character === "\\") return "cannot have a backslash in it";
  return /[?#%]/.test(character)
    ? `cannot have ${character} in it`
    : "cannot have a space or a control character in it";
}

function notCanonicalReason(url: string): string {
  if (withPlainOrigin(url) !== undefined)
    return "must have wss:// and its host in lowercase, and no :443";
  const authority = /^wss:\/\/([^/]*)/i.exec(url)?.[1] ?? "";
  if (authority === "") return "must have its host right after wss://";
  const port = /:\d*$/.exec(authority)?.[0] ?? "";
  const host = authority.slice(0, authority.length - port.length);
  const parsed = new URL(url);
  if (host.replace(/[A-Z]/g, (c) => c.toLowerCase()) !== parsed.hostname)
    return (
      "must have as its host unaccented letters, digits, dots, and hyphens, " +
      "or an IP address in its usual short form"
    );
  if (port === ":" || port.startsWith(":0"))
    return "has a port that is empty or starts with 0";
  return /\/\.\.?(\/|$)/.test(url)
    ? "cannot have . or .. as a part of its path"
    : "cannot have an accented or special character in its path";
}

function sftpRelayUrlProblem(url: string): SftpRelayUrlProblem | undefined {
  if (url.length > MAX_SFTP_RELAY_URL_LENGTH) return "tooLong";
  if (SFTP_RELAY_URL_REFUSED_CHARACTERS.test(url)) return "delimiter";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "notUrl";
  }
  if (parsed.protocol !== "wss:") return "notWss";
  if (parsed.port === "0") return "portZero";
  const canonical = parsed.href;
  const omitsEmptyPathSlash =
    parsed.pathname === "/" && `${url}/` === canonical;
  return url !== canonical && !omitsEmptyPathSlash ? "notCanonical" : undefined;
}

/**
 * A string schema holding the url to {@link sftpRelayUrlRefusal}, whose
 * refusal becomes the issue message, starting with `name`, and names the rule
 * in `params.sftpRelayUrlProblem`.
 */
export function sftpRelayUrlSchema(name: string): z.ZodType<string> {
  return z.string().superRefine((url, ctx) => {
    const refusal = sftpRelayUrlRefusal(url, name);
    if (refusal !== undefined) ctx.addIssue(refusalIssue(refusal));
  });
}

/**
 * {@link sftpRelayUrlSchema} for a url a person entered, which parses to the
 * form {@link readEnteredSftpRelayUrl} gives it.
 */
export function enteredSftpRelayUrlSchema(name: string): z.ZodType<string> {
  return z.string().transform((text, ctx) => {
    const { url, refusal } = readEnteredSftpRelayUrl(text, name);
    if (refusal === undefined) return url;
    ctx.addIssue(refusalIssue(refusal));
    return z.NEVER;
  });
}

function refusalIssue({ message, problem }: SftpRelayUrlError) {
  return {
    code: "custom" as const,
    message,
    params: { sftpRelayUrlProblem: problem },
  };
}
